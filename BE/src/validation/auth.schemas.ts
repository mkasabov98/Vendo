import { z } from "zod";
import { newPassword } from "./common.schemas";

// POST /app/auth/register and POST /app/admin/register
export const registerSchema = z.strictObject({
    email: z.email().max(254),
    password: newPassword,
});

// POST /app/auth/login
// No password-rule check here: existing accounts may predate the current rule.
export const loginSchema = z.strictObject({
    email: z.string().trim().min(1, "is required").max(254),
    password: z.string().min(1, "is required").max(1024),
});

// PATCH /app/user/password
export const changePasswordSchema = z.strictObject({
    currentPassword: z.string().min(1, "is required").max(1024),
    newPassword,
});
