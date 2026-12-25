import { z } from "zod";
import { decimal, id, idParams, nonEmptyString } from "./common.schemas";

const imageUrl = z.union([z.literal(""), z.url({ protocol: /^https?$/ }).max(2048)]);

// Only the fields an admin may set. Server-controlled fields (id, finalPrice,
// starReview, reviewsCount, createdAt, updatedAt) are rejected.
const productFields = {
    name: nonEmptyString(255),
    description: nonEmptyString(10000),
    productCategoryId: id,
    supplyPrice: decimal(0.01, 99999999.99), // DECIMAL(10,2)
    margin: decimal(0, 999.99), // DECIMAL(5,2)
    stock: z.number().int().min(0).max(4294967295),
    imageUrl,
    isActive: z.boolean(),
};

// POST /app/admin/products/create
export const createProductSchema = z.strictObject({
    ...productFields,
    stock: productFields.stock.optional(),
    imageUrl: imageUrl.optional(),
    isActive: productFields.isActive.optional(),
});

// PATCH /app/admin/products/update/:productId
export const updateProductSchema = z.strictObject(productFields).partial();

// PATCH /app/admin/products/bulk-update
export const bulkUpdateProductsSchema = z.strictObject({
    ids: z.array(id).min(1, "ids must be a non-empty array").max(1000),
    update: z
        .strictObject({
            stock: productFields.stock.optional(),
            isActive: z.boolean().optional(),
        })
        .refine((u) => u.stock !== undefined || u.isActive !== undefined, "No valid fields to update"),
});

export const productIdParams = idParams("productId");
