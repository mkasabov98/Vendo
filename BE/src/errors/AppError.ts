// Errors that are safe to show to the client. Anything that is NOT an AppError
// (or one of the known library errors mapped in errorHandler) is treated as an
// unexpected 500: it is logged with its stack trace and its message is hidden.
export class AppError extends Error {
    constructor(
        public readonly status: number,
        message: string,
        // Extra client-safe fields added to the response body, e.g. { code: "MIN_SUBTOTAL", missingCents: 1240 }
        public readonly details?: Record<string, unknown>,
    ) {
        super(message);
        this.name = new.target.name;
    }
}

export class BadRequestError extends AppError {
    constructor(message = "Bad request", details?: Record<string, unknown>) {
        super(400, message, details);
    }
}

export class UnauthorizedError extends AppError {
    constructor(message = "Authentication required") {
        super(401, message);
    }
}

export class ForbiddenError extends AppError {
    constructor(message = "You do not have permission to perform this action") {
        super(403, message);
    }
}

export class CorsRejectedError extends ForbiddenError {
    constructor(public readonly origin: string) {
        super(`CORS: origin ${origin} not allowed`);
    }
}

export class NotFoundError extends AppError {
    constructor(message = "Not found") {
        super(404, message);
    }
}

export class ConflictError extends AppError {
    constructor(message = "Conflict", details?: Record<string, unknown>) {
        super(409, message, details);
    }
}
