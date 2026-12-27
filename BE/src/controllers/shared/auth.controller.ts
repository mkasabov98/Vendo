import { NextFunction, Request, Response } from "express";
import { User } from "../../models/user.model";
import { Cart } from "../../models/cart.model";
import { UserRoles } from "../../enums/user-enums.enum";
import bcrypt from "bcrypt";
import crypto from "crypto";
import { sendWelcomeEmail } from "../../services/email.service";
import { logger } from "../../lib/logger";
import { issueToken } from "../../services/token.service";
import { ConflictError, UnauthorizedError } from "../../errors/AppError";
import { ensureSystemPromotions } from "../../services/promotions/bootstrap";
import { issuePersonalCode } from "../../services/promotions/codes";
import { derivePromotionStatus } from "../../services/promotions/adminPromotions.service";

// Compared against when the email is unknown, so a login for a non-existent account takes as
// long as one with a wrong password (same bcrypt cost as real hashes, see user.model.ts).
const DUMMY_PASSWORD_HASH = bcrypt.hash(crypto.randomBytes(16).toString("hex"), 10);
const INVALID_CREDENTIALS = "Invalid email or password";

// POST /app/auth/register
export const registerUser = async (req: Request, res: Response, next: NextFunction) => {
    const body: { email: string; password: string } = { email: req.body.email, password: req.body.password };
    try {
        const existingUser = await User.findOne({
            where: {
                email: body.email,
            },
        });
        if (!existingUser) {
            const newUser = await User.create({ ...body, role: UserRoles.User });
            await Cart.findOrCreate({ where: { userId: newUser.id } });

            // Personal code of the built-in Welcome promotion (terms editable by admins). While the
            // promotion is not live (paused, ended, not started) new customers get no code.
            const welcome = await ensureSystemPromotions();
            const issued = derivePromotionStatus(welcome, 0) === "active" ? await issuePersonalCode(welcome, newUser.id) : null;
            const offer = issued
                ? { code: issued.code, text: welcome.description + (welcome.validityDays ? ` — valid for ${welcome.validityDays} days` : "") }
                : null;

            sendWelcomeEmail(newUser.email, offer).catch((err) =>
                logger.error({ event: "email.welcome_failed", userId: newUser.id, err }, "Welcome e-mail failed"),
            );
            return res.status(201).json(newUser); // User.toJSON() omits the password hash
        }
        throw new ConflictError("There is a user with that email");
    } catch (error) {
        next(error);
    }
};

// POST /app/auth/login
export const login = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const body = req.body;
        // Login is the one place that needs the hash (excluded by the default scope)
        const existingUser = await User.scope("withPassword").findOne({
            where: {
                email: body.email,
            },
        });

        // Same response and (roughly) same duration whether the email exists or not, so the
        // endpoint cannot be used to find out which emails have an account.
        const passwordMatch = existingUser
            ? await existingUser.checkPassword(body.password)
            : await bcrypt.compare(body.password, await DUMMY_PASSWORD_HASH).then(() => false);
        if (!existingUser || !passwordMatch) {
            throw new UnauthorizedError(INVALID_CREDENTIALS);
        }

        const token = issueToken(existingUser);
        res.status(200).json({
            userData: { email: existingUser.email, id: existingUser.id, role: existingUser.role },
            token,
        });
    } catch (error) {
        next(error);
    }
};
