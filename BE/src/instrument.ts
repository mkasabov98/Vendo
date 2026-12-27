// Must stay the first import of server.ts: it loads .env before the logger reads it, and catches
// errors thrown while the rest of the app is being imported (e.g. a missing secret).
import "dotenv/config";
import { installCrashHandlers } from "./lib/lifecycle";
import { logger } from "./lib/logger";
import { startMonitoring } from "./lib/reportError";

installCrashHandlers();

const monitoring = startMonitoring({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.SENTRY_ENVIRONMENT,
    release: process.env.RAILWAY_GIT_COMMIT_SHA,
    onDeliveryFailure: (reason) => logger.warn({ event: "monitoring.delivery_failed", reason }, "An alert did not reach Sentry"),
});

if (monitoring === "on") logger.info({ event: "monitoring.on" }, "Sentry alerts are on");
if (monitoring === "off") logger.info({ event: "monitoring.off" }, "Sentry alerts are off (no SENTRY_DSN)");
if (monitoring === "invalid") logger.warn({ event: "monitoring.invalid_dsn" }, "Sentry alerts are off: SENTRY_DSN is not valid");
