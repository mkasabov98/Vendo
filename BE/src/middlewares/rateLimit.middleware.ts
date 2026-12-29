import { Request } from "express";
import { rateLimit, Options } from "express-rate-limit";
import { logger } from "../lib/logger";
import { routeOf } from "./requestContext";

// Counters are kept in memory: correct for a single instance. With several instances behind a
// load balancer, use a shared store (Redis/MySQL) so limits are not multiplied per instance.
//
// Client IPs come from req.ip, which relies on the "trust proxy" setting in app.ts
// (Railway sits behind a proxy; without it every client would share the proxy's IP).

const FIFTEEN_MINUTES = 15 * 60 * 1000;
const ONE_HOUR = 60 * 60 * 1000;

const limiter = (name: string, windowMs: number, limit: number, message: string, extra: Partial<Options> = {}) =>
    rateLimit({
        windowMs,
        limit,
        standardHeaders: "draft-7", // RateLimit + Retry-After headers
        legacyHeaders: false,
        message: { message },
        // The IP is logged only here (to spot an attack), and never sent to Sentry.
        handler: (req, res, _next, options) => {
            logger.warn({ event: "http.rate_limited", limiter: name, method: req.method, route: routeOf(req), ip: req.ip }, "Rate limit reached");
            res.status(options.statusCode).send(options.message);
        },
        ...extra,
    });

// Login, per IP: every attempt counts.
export const loginIpLimiter = limiter("login_ip", FIFTEEN_MINUTES, 10, "Too many login attempts. Please try again in 15 minutes.");

// Login, per account: only failed attempts count, so a user who logs in successfully is never
// blocked. Stops slow distributed guessing against one account from many IPs.
export const loginAccountLimiter = limiter(
    "login_account",
    FIFTEEN_MINUTES,
    5,
    "Too many failed login attempts for this account. Please try again in 15 minutes.",
    {
        skipSuccessfulRequests: true,
        keyGenerator: (req: Request) => {
            const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
            return `login-email:${email}`;
        },
    },
);

// Registration, per IP: limits account/discount-code farming and welcome-email flooding.
export const registerIpLimiter = limiter("register_ip", ONE_HOUR, 5, "Too many accounts created from this network. Please try again later.");

// Applying discount codes, per customer (the route is behind authenticate): stops guessing codes.
// Normal use (a few codes, re-applying after cart changes) stays far below the limit.
export const discountCodeLimiter = limiter("discount_code", FIFTEEN_MINUTES, 20, "Too many discount code attempts. Please try again in 15 minutes.", {
    keyGenerator: (req: Request) => `discount-user:${(req as Request & { user?: { id: number } }).user?.id ?? "anonymous"}`,
});

// Excel exports and imports (EXCEL-TEMPLATES-PLAN.md, Phase 0.4), per admin (the routes are behind
// authenticate). Exports can be heavy queries; this stops a stuck button or script from hammering the DB.
const TEN_MINUTES = 10 * 60 * 1000;
const perAdmin = (prefix: string) => (req: Request) => `${prefix}:${(req as Request & { user?: { id: number } }).user?.id ?? "anonymous"}`;

export const exportLimiter = limiter("excel_export", TEN_MINUTES, 30, "Too many exports. Please wait a few minutes and try again.", {
    keyGenerator: perAdmin("export-user"),
});
// A dry run and an apply count as two.
export const importLimiter = limiter("excel_import", TEN_MINUTES, 60, "Too many imports. Please wait a few minutes and try again.", {
    keyGenerator: perAdmin("import-user"),
});
