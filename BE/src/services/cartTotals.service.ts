// The ONLY place cart money is calculated. GET /cart (what the customer sees) and
// createPaymentIntent (what Stripe charges) both use it, so the displayed total always
// equals the charged amount.
//
// All arithmetic is done in integer cents. Prices are DECIMAL(10,2) (strings from mysql2),
// so converting them to cents is exact after rounding away float noise.

export interface CartLine {
    price: number | string; // unit price, e.g. "69.75"
    quantity: number;
    isActive?: boolean; // inactive lines are shown but excluded from the totals
}

export interface CartTotals {
    subtotalCents: number;
    discountCents: number;
    totalCents: number;
    discountPercentage: number | null;
}

export const toCents = (amount: number | string): number => Math.round(Number(amount) * 100);
export const fromCents = (cents: number): number => cents / 100;

export function computeCartTotals(lines: CartLine[], discountPercentage: number | string | null): CartTotals {
    const subtotalCents = lines
        .filter((l) => l.isActive !== false)
        .reduce((sum, l) => sum + toCents(l.price) * l.quantity, 0);

    const pct = discountPercentage === null ? null : Number(discountPercentage);
    // Discount rounded once per order, half-up, with integer math only:
    // percentage in basis points (10% -> 1000), cents * bp / 10000, + 5000 to round half-up.
    const discountCents = pct ? Math.floor((subtotalCents * Math.round(pct * 100) + 5000) / 10000) : 0;

    return {
        subtotalCents,
        discountCents,
        totalCents: subtotalCents - discountCents,
        discountPercentage: pct || null,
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
