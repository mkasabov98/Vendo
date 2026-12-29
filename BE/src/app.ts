require("dotenv").config();
import express from "express";
import cors from "cors";
import helmet from "helmet";
import sequelize from "./config/database";
import { syncSchema } from "./config/schemaSync";

import "./models/index";
//Routes
import adminRoutes from "./routes/admin/index";
import storefrontRoutes from "./routes/storefront/index";
import authRoutes from "./routes/shared/auth.routes";
import userRoutes from "./routes/shared/user.routes";
//Middlewares
import { errorHandler } from "./middlewares/errorHandler";
import { requestContext } from "./middlewares/requestContext";
import { CorsRejectedError, NotFoundError } from "./errors/AppError";
import { fatalExit } from "./lib/lifecycle";
import { handleStripeWebhook } from "./controllers/storefront/order.controller";
import { startStaleOrderReconciliation } from "./jobs/staleOrderReconciliation";
import { startOutboxWorker } from "./services/outbox.service";
import { initPromotions } from "./services/promotions/bootstrap";

const app = express();

// Number of proxies between the client and this app (Railway: 1), so req.ip is the real client
// IP (used by the rate limiters). Too high a value lets clients spoof their IP through
// X-Forwarded-For; use TRUST_PROXY=0 when the app is exposed directly without a proxy.
app.set("trust proxy", parseTrustProxy(process.env.TRUST_PROXY ?? "1"));

// First, so also the webhook (mounted ahead of everything else) and body-parser errors have a request id.
app.use(requestContext);

// Standard security headers (nosniff, HSTS, frame/CORP policies, ...) and no X-Powered-By.
app.use(helmet());

app.post('/webhook', express.raw({ type: 'application/json' }), handleStripeWebhook);
// Middlewares
const allowedOrigins = (process.env.FRONTEND_URL || "http://localhost:4200")
    .split(",")
    .map((o) => o.trim());

// Mobile testing on local network
// allowedOrigins.push("http://192.168.100.3:4200");

app.use(cors({
    origin: (origin, callback) => {
        if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
        callback(new CorsRejectedError(origin));
    },
    credentials: true,
    exposedHeaders: ["X-Request-Id", "Content-Disposition"], // Content-Disposition: the filename of Excel downloads
}));
app.use(express.json());

//Routes
app.use("/app", storefrontRoutes);
app.use("/app/admin", adminRoutes);
app.use("/app/auth", authRoutes);
app.use("/app/user", userRoutes);

// Unknown routes: JSON like every other error (Express' own page is HTML and echoes the path).
app.use((_req, _res, next) => next(new NotFoundError()));
app.use(errorHandler);

// DB_SYNC=true updates the schema automatically on boot to match the models (new tables,
// columns and indexes; changed columns). It never drops columns — see config/schemaSync.ts.
// Interim solution until versioned migrations replace it (see MIGRATIONS-PLAN.md).
const startupPromise =
    process.env.DB_SYNC === "true"
        ? syncSchema()
        : sequelize.authenticate();

startupPromise
    .then(async () => {
        await initPromotions(); // Welcome promotion + backfill of older codes/orders (idempotent)
        startStaleOrderReconciliation();
        startOutboxWorker(); // executes queued refunds, emails and admin alerts (with retries)
    })
    .catch((err) => fatalExit("server.boot_failed", err, "Database startup failed, shutting down (is MySQL running?)"));

function parseTrustProxy(value: string): boolean | number | string {
    if (value === "true") return true;
    if (value === "false") return false;
    if (/^\d+$/.test(value)) return Number(value);
    return value; // e.g. "loopback" or a list of proxy IPs/subnets
}

export default app;
