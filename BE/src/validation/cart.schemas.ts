import { z } from "zod";
import { id, idParams } from "./common.schemas";

// PATCH /app/cart/updateProduct  (quantity 0 removes the item)
export const updateCartProductSchema = z.strictObject({
    productId: id,
    quantity: z.number().int().min(0).max(10000),
    increment: z.boolean().optional(),
});

// PATCH /app/cart/updateCart  (guest cart merged on login)
// Items come from the browser's localStorage, possibly written by older app versions,
// so unknown keys are stripped rather than rejected.
export const bulkUpdateCartSchema = z
    .array(
        z.object({
            productId: id,
            productQuantity: z.number().int().min(1).max(10000),
        }),
    )
    .max(500);

// POST /app/cart/validate-discount
export const validateDiscountSchema = z.strictObject({
    code: z.string().trim().min(1, "is required").max(255),
});

// POST /app/cart/create-payment-intent
export const createPaymentIntentSchema = z.strictObject({
    addressId: id,
});

export const cartProductIdParams = idParams("productId");
