export interface updateCartProductResponse {
    productId: number;
    quantity: number;
}

export interface cartProduct {
    productId: number;
    quantity?: number;
    name: string;
    starReview: number;
    description: string;
    category: string;
    stock: number;
    price: number;
    imageUrl: string;
    isActive: boolean;
}

// Money is calculated by the backend (GET /cart) in integer cents; the UI only displays it.
export interface cartTotals {
    subtotal: number;
    discount: number;
    total: number;
    discountPercentage: number | null;
}

// The discount code attached to the cart, as evaluated by the backend (the same rules as checkout).
// A code can be attached but not applied yet, e.g. "Add $12.40 more to use HOLIDAY20".
export interface cartDiscount {
    code: string;
    description: string | null;
    type: "percent" | "fixed" | null;
    percentage: number | null; // percent codes
    amountOff: number | null; // fixed-amount codes, dollars
    minSubtotal: number | null;
    minItems: number | null;
    maxDiscount: number | null; // cap for percent codes
    applied: boolean;
    savings: number; // dollars saved on the current cart (0 when not applied)
    reason: string | null; // why it does not apply, e.g. "MIN_SUBTOTAL"
    message: string | null; // customer-facing explanation
    missing?: number; // dollars missing to reach the minimum
    missingItems?: number;
}

export interface getCartProductsResponse {
    items: cartProduct[];
    totalPrice?: number;
    discount: cartDiscount | null;
    totals?: cartTotals;
}

// POST /cart/discount — one code per order, the higher saving wins
export interface applyDiscountResponse {
    decision: "replace" | "keep" | "already_applied";
    message: string;
    discount: cartDiscount | null;
    totals: cartTotals;
}

// GET /discounts — the customer's "My discounts" tab
export type myDiscountStatus = "available" | "upcoming" | "used" | "expired" | "unavailable";
export interface myDiscount extends cartDiscount {
    status: myDiscountStatus;
    kind: "personal" | "shared";
    startsAt: string | null;
    expiresAt: string | null;
    usedAt: string | null;
    inCart: boolean;
}
export interface myDiscountsResponse {
    available: myDiscount[];
    history: myDiscount[];
}

// 409 from create-payment-intent: the total changed, or the code ran out, between showing the cart and paying
export interface checkoutConflict {
    code: "TOTAL_CHANGED" | "DISCOUNT_UNAVAILABLE";
    message: string;
    total?: number;
    reason?: string;
    discount?: cartDiscount | null;
}

// Result of merging the guest cart into the user's cart after login (PATCH /cart/updateCart)
export interface mergeCartResponse {
    message: string;
    merged: { productId: number; added: number }[];
    adjusted: { productId: number; requested: number; added: number }[];
    skipped: { productId: number; requested: number; reason: "not_found" | "unavailable" | "out_of_stock" }[];
}
