import jwt from "jsonwebtoken";
import { User } from "../models/user.model";
import { UserRoles } from "../enums/user-enums.enum";
import { UnauthorizedError } from "../errors/AppError";

const TOKEN_TTL_SECONDS = 3600;

interface TokenPayload {
    id: number;
    role: number;
    email: string;
    tv?: number; // token version; absent in tokens issued before revocation existed
}

export interface AuthenticatedUser {
    id: number;
    role: UserRoles;
    email: string;
}

export function issueToken(user: Pick<User, "id" | "role" | "email" | "tokenVersion">): string {
    const payload: TokenPayload = { id: user.id, role: user.role, email: user.email, tv: user.tokenVersion };
    return jwt.sign(payload, process.env.JWT_SECRET!, { expiresIn: TOKEN_TTL_SECONDS });
}

// Verifies the signature/expiry AND that the token has not been revoked.
// Role and email come from the database, not the token, so a demoted admin or a changed
// role takes effect on the next request instead of when the token expires.
// Throws jsonwebtoken errors (mapped to 401 by errorHandler) or UnauthorizedError.
export async function verifyToken(token: string): Promise<AuthenticatedUser> {
    const decoded = jwt.verify(token, process.env.JWT_SECRET!) as TokenPayload;

    const user = await User.findByPk(decoded.id, { attributes: ["id", "role", "email", "tokenVersion"] });
    // Tokens issued before this check existed have no "tv": treat them as version 0, so they
    // stay valid until they expire, but are still revoked by the first password change.
    // The e-mail must match too: after the database is re-seeded/reset, ids are reassigned and
    // every tokenVersion is 0 again, so an old token would otherwise act as whichever account now
    // has that id (e.g. a customer's old token landing on the admin's id, or the reverse).
    if (!user || user.tokenVersion !== (decoded.tv ?? 0) || user.email !== decoded.email) {
        throw new UnauthorizedError("Your session is no longer valid. Please log in again.");
    }

    return { id: user.id, role: user.role, email: user.email };
}
