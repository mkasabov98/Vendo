import { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { UserRoles } from "../enums/user-enums.enum";
import { ForbiddenError, UnauthorizedError } from "../errors/AppError";
import { addLogContext } from "../lib/logContext";
import { verifyToken } from "../services/token.service";

export interface AuthRequest extends Request {
    user?: { id: number; role: number; email: string };
}

const bearerToken = (req: Request): string | null => {
    const header = req.headers.authorization;
    return header && header.startsWith("Bearer ") ? header.split(" ")[1] : null;
};

// Attaches req.user when a valid, non-revoked token is present; otherwise continues as a guest.
export const optionalAuthenticate = async (req: AuthRequest, _res: Response, next: NextFunction) => {
    const token = bearerToken(req);
    if (!token) return next();
    try {
        req.user = await verifyToken(token);
        addLogContext({ userId: req.user.id });
        next();
    } catch (error) {
        // invalid, expired or revoked token — treat as unauthenticated; real failures (e.g. DB down) propagate
        if (error instanceof jwt.JsonWebTokenError || error instanceof UnauthorizedError) return next();
        next(error);
    }
};

export const authenticate = async (req: AuthRequest, _res: Response, next: NextFunction) => {
    try {
        const token = bearerToken(req);
        if (!token) throw new UnauthorizedError("No token provided");

        // Invalid/expired tokens throw jsonwebtoken errors (401 via errorHandler);
        // revoked tokens and deleted users throw UnauthorizedError.
        req.user = await verifyToken(token);
        addLogContext({ userId: req.user.id });
        next();
    } catch (error) {
        next(error);
    }
};

// Use after `authenticate`. Apply at router level so every route in the router is
// protected, instead of repeating a role check inside each controller.
export const requireRole =
    (...roles: UserRoles[]) =>
    (req: AuthRequest, _res: Response, next: NextFunction) => {
        if (!req.user) return next(new UnauthorizedError());
        if (!roles.includes(req.user.role)) return next(new ForbiddenError());
        next();
    };
