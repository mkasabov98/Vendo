import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { ZodError } from "zod";
import { ForeignKeyConstraintError, UniqueConstraintError, ValidationError as SequelizeValidationError } from "sequelize";
import { AppError, CorsRejectedError } from "../errors/AppError";
import { getLogContext } from "../lib/logContext";
import { logger } from "../lib/logger";
import { routeOf } from "./requestContext";

interface ErrorBody {
    message: string;
    [key: string]: unknown;
    errors?: { path: string; message: string }[];
}

// Maps every error to an HTTP status and a client-safe body.
// Returns null for unexpected errors, which become a logged 500.
type HttpLikeError = Error & { status: number; expose?: boolean };
type LegacyThrow = { status: number; message: string };

const isHttpLikeError = (err: unknown): err is HttpLikeError =>
    err instanceof Error && typeof (err as Partial<HttpLikeError>).status === "number";

const isLegacyThrow = (err: unknown): err is LegacyThrow =>
    err !== null &&
    typeof err === "object" &&
    !(err instanceof Error) &&
    typeof (err as Partial<LegacyThrow>).status === "number" &&
    typeof (err as Partial<LegacyThrow>).message === "string";

function classify(err: unknown): { status: number; body: ErrorBody } | null {
    if (err instanceof AppError) {
        return { status: err.status, body: { ...(err.details ?? {}), message: err.message } };
    }

    // Request validation (zod schemas in src/validation)
    if (err instanceof ZodError) {
        const errors = err.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
        const first = errors[0];
        return {
            status: 400,
            body: { message: first ? `Invalid request: ${first.path ? first.path + " - " : ""}${first.message}` : "Invalid request", errors },
        };
    }

    // JWT (TokenExpiredError extends JsonWebTokenError, so check it first)
    if (err instanceof jwt.TokenExpiredError) {
        return { status: 401, body: { message: "Your session has expired. Please log in again." } };
    }
    if (err instanceof jwt.JsonWebTokenError || err instanceof jwt.NotBeforeError) {
        return { status: 401, body: { message: "Invalid authentication token" } };
    }

    // Sequelize (UniqueConstraintError extends ValidationError, so check it first)
    if (err instanceof UniqueConstraintError) {
        return { status: 409, body: { message: "A record with these values already exists" } };
    }
    if (err instanceof SequelizeValidationError) {
        const errors = err.errors.map((e) => ({ path: e.path ?? "", message: e.message }));
        return { status: 400, body: { message: "Invalid data", errors } };
    }
    if (err instanceof ForeignKeyConstraintError) {
        return { status: 400, body: { message: "A referenced record does not exist" } };
    }

    // A path that cannot be URL-decoded (%E0). The router sets the status; a URIError of our own stays a 500.
    if (err instanceof URIError && isHttpLikeError(err) && err.status === 400) {
        return { status: 400, body: { message: "Invalid URL" } };
    }
    // Malformed JSON: the parser's message quotes the body, which can hold a password.
    if (isHttpLikeError(err) && (err as { type?: string }).type === "entity.parse.failed") {
        return { status: 400, body: { message: "Invalid JSON in request body" } };
    }

    // Errors from Express / body-parser (e.g. malformed JSON) carry status + expose
    if (isHttpLikeError(err) && err.expose === true) {
        return { status: err.status, body: { message: err.message } };
    }

    // Legacy plain-object throws: `throw { status: 404, message: "..." }`.
    // Kept so existing controllers keep working; new code should throw AppError.
    if (isLegacyThrow(err) && err.status >= 400 && err.status < 500) {
        return { status: err.status, body: { message: err.message } };
    }

    return null;
}

const where = (req: Request) => ({ method: req.method, route: routeOf(req) });

const logUnexpected = (err: unknown, req: Request) =>
    logger.error({ event: "http.unhandled_error", ...where(req), err }, "Unhandled error");

// Handled, but worth a look. Other 4xx are the client's mistake and only get the request line.
function logSuspicious(err: unknown, req: Request) {
    if (err instanceof CorsRejectedError) {
        logger.warn({ event: "http.cors_rejected", ...where(req), origin: err.origin }, "Origin not allowed (is FRONTEND_URL right?)");
    } else if (err instanceof SequelizeValidationError || err instanceof ForeignKeyConstraintError) {
        // UniqueConstraintError is a ValidationError too. Often a bug of ours, not of the client.
        logger.warn({ event: "http.db_rejected", ...where(req), err }, "The database rejected a write");
    }
}

// Express recognises an error handler by its four parameters, so _next has to stay.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export const errorHandler = (err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) {
        // Too late to respond. Not next(err): Express would close the socket too, but print the raw stack.
        logUnexpected(err, req);
        req.socket.destroy();
        return;
    }

    const known = classify(err);
    if (known) {
        if (known.status >= 500) logUnexpected(err, req);
        else logSuspicious(err, req);
        return res.status(known.status).json(known.body);
    }

    // Unexpected error: log everything server-side, reveal nothing to the client but the id to search for.
    logUnexpected(err, req);
    return res.status(500).json({ message: "Internal server error", requestId: getLogContext().requestId });
};
