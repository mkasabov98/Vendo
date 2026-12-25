import { z } from "zod";
import { id, idParams } from "./common.schemas";

const reviewFields = {
    starReview: z.number().int().min(1).max(5),
    review: z.string().trim().max(255).nullable().optional(),
};

// POST /app/review
export const createReviewSchema = z.strictObject({
    productId: id,
    ...reviewFields,
});

// PUT /app/review/:reviewId
export const updateReviewSchema = z.strictObject(reviewFields);

export const reviewIdParams = idParams("reviewId");
export const reviewProductIdParams = idParams("productId");
