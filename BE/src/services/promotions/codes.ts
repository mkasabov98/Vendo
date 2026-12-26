import crypto from "crypto";
import { Transaction, UniqueConstraintError } from "sequelize";
import { DiscountCode } from "../../models/discountCode.model";
import { Promotion } from "../../models/promotion.model";

// Codes are stored uppercase and matched case-insensitively ("xmas20" = "XMAS20").
export const normalizeCode = (code: string): string => code.trim().toUpperCase();

// prefix + 8 random hex chars, e.g. WELCOME-3F9A1C2B (same format as the original welcome codes)
export const generateCode = (prefix: string | null): string =>
    normalizeCode((prefix ?? "") + crypto.randomBytes(4).toString("hex"));

// The promotion's money terms, copied onto a personal code when it is issued (PROMOTIONS-PLAN.md AD2).
export function snapshotTerms(promotion: Promotion) {
    return {
        discountType: promotion.discountType,
        percentBp: promotion.percentBp,
        amountOffCents: promotion.amountOffCents,
        maxDiscountCents: promotion.maxDiscountCents,
        minSubtotalCents: promotion.minSubtotalCents,
        minItems: promotion.minItems,
        // legacy column, read by the admin order drawer
        discountPercentage: promotion.discountType === "percent" && promotion.percentBp !== null ? promotion.percentBp / 100 : null,
    };
}

// Personal code expiry: issue time + validityDays, never later than the promotion's end.
export function personalCodeExpiry(promotion: Promotion, now: Date): Date | null {
    let expiry: Date | null = null;
    if (promotion.validityDays) {
        expiry = new Date(now.getTime() + promotion.validityDays * 24 * 60 * 60 * 1000);
    }
    if (promotion.endsAt && (!expiry || promotion.endsAt < expiry)) {
        expiry = new Date(promotion.endsAt);
    }
    return expiry;
}

// Creates a personal code for one customer (welcome offer, admin-issued codes).
export async function issuePersonalCode(
    promotion: Promotion,
    userId: number,
    options: { transaction?: Transaction; now?: Date } = {},
): Promise<DiscountCode> {
    if (promotion.codeKind !== "personal") {
        throw new Error(`Promotion ${promotion.id} has shared codes; personal codes cannot be issued for it`);
    }
    const now = options.now ?? new Date();
    for (let attempt = 1; ; attempt++) {
        try {
            return await DiscountCode.create(
                {
                    code: generateCode(promotion.codePrefix),
                    promotionId: promotion.id,
                    userId,
                    expirationDate: personalCodeExpiry(promotion, now),
                    ...snapshotTerms(promotion),
                },
                { transaction: options.transaction },
            );
        } catch (err) {
            // 4 random bytes: a collision is rare but possible, so retry with a new code
            if (err instanceof UniqueConstraintError && attempt < 5) continue;
            throw err;
        }
    }
}
