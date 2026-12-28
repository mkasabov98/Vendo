// POST /cart/lines, PATCH /cart/lines/:lineId
export interface cartLineResponse {
    lineId: number;
    variantId?: number;
    quantity: number;
}

// One cart line = one variant. Logged in: from GET /cart (lineId set). Guest: from
// GET /products/variants (lineId null) plus the quantity kept in the browser.
export interface cartProduct {
    lineId: number | null;
    productId: number;
    variantId: number;
    quantity?: number;
    name: string;
    variantLabel: string | null; // "Red / M"
    options: { name: string; value: string }[];
    sku: string | null;
    starReview: number | string | null;
    category: string;
    stock: number; // of the variant
    price: number;
    imageUrl: string;
    isActive: boolean;
}

// The guest cart in localStorage: variant ids and quantities only
export interface guestCartLine {
    variantId: number;
    quantity: number;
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

// Result of adding many variants at once: guest cart merge after login (POST /cart/merge) and
// re-order (POST /cart/reorder/:orderId)
export interface mergeCartResponse {
    message: string;
    merged: { variantId: number; productId: number; added: number }[];
    adjusted: { variantId: number; productId: number; requested: number; added: number }[];
    skipped: { variantId: number; productId: number | null; requested: number; reason: "not_found" | "unavailable" | "out_of_stock" }[];
}
