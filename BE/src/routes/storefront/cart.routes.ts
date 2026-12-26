import { Router } from "express";
import { bulkUpdateCart, deleteProductFromCart, getAllProductsInCart, updateCartProduct, applyDiscountCode, removeDiscountCode } from "../../controllers/storefront/cart.controller";
import { authenticate, requireRole } from "../../middlewares/authenticate.middleware";
import { validate } from "../../middlewares/validate.middleware";
import { discountCodeLimiter } from "../../middlewares/rateLimit.middleware";
import { UserRoles } from "../../enums/user-enums.enum";
import {
    bulkUpdateCartSchema,
    cartProductIdParams,
    createPaymentIntentSchema,
    updateCartProductSchema,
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
router.patch("/updateProduct", validate({ body: updateCartProductSchema }), updateCartProduct);
router.patch("/updateCart", validate({ body: bulkUpdateCartSchema }), bulkUpdateCart);
router.delete("/deleteProduct/:productId", validate({ params: cartProductIdParams }), deleteProductFromCart);
router.get("/", getAllProductsInCart);

export default router;
