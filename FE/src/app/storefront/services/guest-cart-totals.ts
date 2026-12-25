import { cartTotals } from "../models/cart.models";

// Guests cannot use discount codes and never pay before logging in (after login the backend
// computes the totals), so the guest subtotal is the only money calculated in the browser.
// Same cents arithmetic as the backend (BE/src/services/cartTotals.service.ts).
export function guestCartTotals(lines: { price: number | string; quantity?: number; isActive: boolean }[]): cartTotals {
    const subtotalCents = lines
        .filter((l) => l.isActive)
        .reduce((sum, l) => sum + Math.round(Number(l.price) * 100) * (l.quantity ?? 0), 0);
    return { subtotal: subtotalCents / 100, discount: 0, total: subtotalCents / 100, discountPercentage: null };
}
