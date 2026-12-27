import { randomUUID } from "node:crypto";
import { NextFunction, Request, Response } from "express";
import { getLogContext, runWithLogContext } from "../lib/logContext";
import { logger } from "../lib/logger";

// The first middleware: every request gets an id, and some get a log line (ERROR-LOGGING-PLAN.md 3.6, D3).

const SLOW_MS = 1000;
const READS = new Set(["GET", "HEAD", "OPTIONS"]);

const routeKey = Symbol("route");
type Tracked = Request & { [routeKey]?: () => string };

// The pattern that matched (/app/products/:productId), never the typed path, which can hold anything.
// If none matched, the deepest router that was entered (/app/admin/*).
export const routeOf = (req: Request): string => (req as Tracked)[routeKey]?.() ?? "unknown";

// Watched while routing, because afterwards it is gone: Express resets req.baseUrl on the way to the
// error handler. Mount paths are constants in the code, so lowercasing them loses nothing.
function trackRoute(req: Tracked) {
    let baseUrl = req.baseUrl;
    let deepest = "";
    let route: Request["route"] = req.route;
    let pattern: string | undefined;
    Object.defineProperties(req, {
        baseUrl: {
            configurable: true,
            enumerable: true,
            get: () => baseUrl,
            set(value: string) {
                baseUrl = value;
                if (value.length > deepest.length) deepest = value.toLowerCase();
            },
        },
        route: {
            configurable: true,
            enumerable: true,
            get: () => route,
            set(value: Request["route"]) {
                route = value;
                if (typeof value?.path === "string") pattern = `${baseUrl.toLowerCase()}${value.path}`.replace(/(.)\/$/, "$1");
            },
        },
    });
    req[routeKey] = () => pattern ?? `${deepest.replace(/\/+$/, "")}/*`;
}

export function requestContext(req: Request, res: Response, next: NextFunction) {
    const requestId = randomUUID(); // always ours: a client's id could be forged
    const started = performance.now();
    res.setHeader("X-Request-Id", requestId);
    trackRoute(req);

    runWithLogContext({ requestId }, () => {
        const context = getLogContext(); // also sees the userId that authenticate adds later
        res.on("close", () => {
            const durationMs = Math.round(performance.now() - started);
            const leftEarly = !res.writableFinished;
            const status = res.statusCode;
            if (READS.has(req.method) && status < 400 && durationMs <= SLOW_MS && !leftEarly) return;

            runWithLogContext(context, () => {
                const fields = {
                    event: "http.request",
                    method: req.method,
                    route: routeOf(req),
                    status,
                    durationMs,
                    ...(leftEarly && { reason: "client_closed" }),
                };
                // A 5xx is only a warning here: the error itself was logged (and alerted) by the errorHandler.
                if (status >= 500) logger.warn(fields);
                else logger.info(fields);
            });
        });
        next();
    });
}
