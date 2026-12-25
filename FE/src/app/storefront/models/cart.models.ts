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

export interface getCartProductsResponse {
    items: cartProduct[];
    totalPrice?: number;
    discount: { code: string; percentage: number } | null;
    totals?: cartTotals;
}

// Result of merging the guest cart into the user's cart after login (PATCH /cart/updateCart)
export interface mergeCartResponse {
    message: string;
    merged: { productId: number; added: number }[];
    adjusted: { productId: number; requested: number; added: number }[];
    skipped: { productId: number; requested: number; reason: "not_found" | "unavailable" | "out_of_stock" }[];
}
