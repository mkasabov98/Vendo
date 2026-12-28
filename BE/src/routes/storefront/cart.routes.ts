import { Router } from "express";
import {
    addCartLine,
    applyDiscountCode,
    deleteCartLine,
    getAllProductsInCart,
    mergeGuestCart,
    removeDiscountCode,
    reorder,
    updateCartLine,
} from "../../controllers/storefront/cart.controller";
import { authenticate, requireRole } from "../../middlewares/authenticate.middleware";
import { validate } from "../../middlewares/validate.middleware";
import { discountCodeLimiter } from "../../middlewares/rateLimit.middleware";
import { UserRoles } from "../../enums/user-enums.enum";
import {
    addCartLineSchema,
    cartLineIdParams,
    mergeCartSchema,
    reorderParams,
    updateCartLineSchema,
    createPaymentIntentSchema,
    validateDiscountSchema,
} from "../../validation/cart.schemas";
import { createPaymentIntent } from "../../controllers/storefront/order.controller";

const router = Router();

// Customer-only router
router.use(authenticate, requireRole(UserRoles.User));

router.post("/create-payment-intent", validate({ body: createPaymentIntentSchema }), createPaymentIntent);
// Apply a code. /validate-discount is the pre-promotions path, kept while older frontends are cached.
router.post("/discount", discountCodeLimiter, validate({ body: validateDiscountSchema }), applyDiscountCode);
router.post("/validate-discount", discountCodeLimiter, validate({ body: validateDiscountSchema }), applyDiscountCode);
router.delete("/discount", removeDiscountCode);
router.post("/lines", validate({ body: addCartLineSchema }), addCartLine);
router.patch("/lines/:lineId", validate({ params: cartLineIdParams, body: updateCartLineSchema }), updateCartLine);
router.delete("/lines/:lineId", validate({ params: cartLineIdParams }), deleteCartLine);
router.post("/merge", validate({ body: mergeCartSchema }), mergeGuestCart);
router.post("/reorder/:orderId", validate({ params: reorderParams }), reorder);
router.get("/", getAllProductsInCart);

export default router;
