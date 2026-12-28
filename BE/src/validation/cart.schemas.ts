import { z } from "zod";
import { id, idParams } from "./common.schemas";

// POST /app/cart/lines
export const addCartLineSchema = z.strictObject({
    variantId: id,
    quantity: z.number().int().min(1).max(10000),
});

// PATCH /app/cart/lines/:lineId  (0 removes the line)
export const updateCartLineSchema = z.strictObject({
    quantity: z.number().int().min(0).max(10000),
});

// POST /app/cart/merge  (guest cart merged on login). Items come from the browser's localStorage,
// so unknown keys are stripped rather than rejected.
export const mergeCartSchema = z
    .array(
        z.object({
            variantId: id,
            quantity: z.number().int().min(1).max(10000),
        }),
    )
    .max(500);

export const cartLineIdParams = idParams("lineId");
export const reorderParams = idParams("orderId");

// POST /app/cart/discount (and the legacy /app/cart/validate-discount)
export const validateDiscountSchema = z.strictObject({
    code: z.string().trim().min(1, "is required").max(255),
});

// POST /app/cart/create-payment-intent
export const createPaymentIntentSchema = z.strictObject({
    addressId: id,
    // The total the customer was shown, in cents. If the server computes a different amount
    // (e.g. the promotion ended a second ago) the payment is refused with 409 TOTAL_CHANGED.
    // Optional only for frontends from before promotions.
    expectedTotalCents: z.number().int().min(0).optional(),
});

