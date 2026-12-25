import { z } from "zod";

// Route params arrive as strings. Accept only plain digits ("12"), not "1e3", " 12", "12abc".
export const idParam = z
    .string()
    .regex(/^\d+$/, "must be a positive integer")
    .transform(Number)
    .pipe(z.number().int().positive().max(4294967295));

export const idParams = <K extends string>(...names: K[]) =>
    z.object(Object.fromEntries(names.map((n) => [n, idParam])) as Record<K, typeof idParam>);

export const id = z.number().int().positive().max(4294967295);

// MySQL DECIMAL columns are returned as strings ("10.00"), and the admin form sends
// them back unchanged when editing, so accept both numbers and numeric strings.
export const decimal = (min: number, max: number) =>
    z
        .union([z.number(), z.string().trim().regex(/^-?\d+(\.\d+)?$/, "must be a number").transform(Number)])
        .pipe(z.number().finite().min(min).max(max));

export const nonEmptyString = (max: number) => z.string().trim().min(1, "is required").max(max);

// Same rule as the frontend forms (register, change password, create admin).
// Only ASCII characters are allowed, so 72 characters = bcrypt's 72-byte limit.
export const PASSWORD_RULE_MESSAGE =
    "Password must be 8-72 characters and include an uppercase letter, a lowercase letter, a number, and a special character (!@#$%^&*).";
export const newPassword = z
    .string()
    .max(72, PASSWORD_RULE_MESSAGE)
    .regex(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[!@#$%^&*])[A-Za-z\d!@#$%^&*]{8,}$/, PASSWORD_RULE_MESSAGE);
