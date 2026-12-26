// The ONLY place cart money is calculated. GET /cart (what the customer sees) and
// createPaymentIntent (what Stripe charges) both use it, so the displayed total always
// equals the charged amount.
//
// All arithmetic is done in integer cents. Prices are DECIMAL(10,2) (strings from mysql2),
// so converting them to cents is exact after rounding away float noise.
// The discount amount comes from the discount engine (services/promotions/discountEngine.ts).
// Eligibility is decided by the caller: pass `null` when no code applies.

import { DiscountTerms, discountAmountCents } from "./promotions/discountEngine";

export interface CartLine {
    price: number | string; // unit price, e.g. "69.75"
    quantity: number;
    isActive?: boolean; // inactive lines are shown but excluded from the totals
}

export interface CartTotals {
    subtotalCents: number;
    discountCents: number;
    totalCents: number;
    discountPercentage: number | null; // percent codes only (shown as "Discount (10%)")
}

export const toCents = (amount: number | string): number => Math.round(Number(amount) * 100);
export const fromCents = (cents: number): number => cents / 100;

const activeLines = (lines: CartLine[]) => lines.filter((l) => l.isActive !== false);

export const cartSubtotalCents = (lines: CartLine[]): number =>
    activeLines(lines).reduce((sum, l) => sum + toCents(l.price) * l.quantity, 0);

// Units of active lines, for "minimum N items" promotions.
export const cartItemCount = (lines: CartLine[]): number => activeLines(lines).reduce((sum, l) => sum + l.quantity, 0);

export function computeCartTotals(lines: CartLine[], discount: DiscountTerms | null): CartTotals {
    const subtotalCents = cartSubtotalCents(lines);
    const discountCents = discount ? discountAmountCents(discount, subtotalCents) : 0;

    return {
        subtotalCents,
        discountCents,
        totalCents: subtotalCents - discountCents,
        discountPercentage: discount?.type === "percent" && discount.percentBp ? discount.percentBp / 100 : null,
    };
}

// Shape sent to the frontend: amounts in dollars with at most 2 decimals (exact, derived from cents).
export function toApiTotals(t: CartTotals) {
    return {
        subtotal: fromCents(t.subtotalCents),
        discount: fromCents(t.discountCents),
        total: fromCents(t.totalCents),
        discountPercentage: t.discountPercentage,
    };
}
