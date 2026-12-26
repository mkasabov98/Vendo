import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { ZodError } from "zod";
import { ForeignKeyConstraintError, UniqueConstraintError, ValidationError as SequelizeValidationError } from "sequelize";
import { AppError } from "../errors/AppError";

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

export const errorHandler = (err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err);

    const known = classify(err);
    if (known) {
        return res.status(known.status).json(known.body);
    }

    // Unexpected error: log everything server-side, reveal nothing to the client.
    console.error(`[error] ${req.method} ${req.originalUrl}`, err);
    return res.status(500).json({ message: "Internal server error" });
};
