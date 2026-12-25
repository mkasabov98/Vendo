import { Router } from "express";
import { createReview, getReviewsByProductId, updateReview } from "../../controllers/storefront/review.controller";
import { authenticate, optionalAuthenticate, requireRole } from "../../middlewares/authenticate.middleware";
import { validate } from "../../middlewares/validate.middleware";
import { UserRoles } from "../../enums/user-enums.enum";
import { createReviewSchema, reviewIdParams, reviewProductIdParams, updateReviewSchema } from "../../validation/review.schemas";

const router = Router();
const customerOnly = [authenticate, requireRole(UserRoles.User)];

// Reading reviews is public; writing them is customer-only (so roles are applied per route).
router.get("/:productId", optionalAuthenticate, validate({ params: reviewProductIdParams }), getReviewsByProductId);
router.post("/", ...customerOnly, validate({ body: createReviewSchema }), createReview);
router.put("/:reviewId", ...customerOnly, validate({ params: reviewIdParams, body: updateReviewSchema }), updateReview);

export default router;
