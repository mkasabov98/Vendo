import { Router } from "express";
import { bulkUpdateCart, deleteProductFromCart, getAllProductsInCart, updateCartProduct, validateDiscountCode, removeDiscountCode } from "../../controllers/storefront/cart.controller";
import { authenticate, requireRole } from "../../middlewares/authenticate.middleware";
import { validate } from "../../middlewares/validate.middleware";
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
router.post("/validate-discount", validate({ body: validateDiscountSchema }), validateDiscountCode);
router.delete("/discount", removeDiscountCode);
router.patch("/updateProduct", validate({ body: updateCartProductSchema }), updateCartProduct);
router.patch("/updateCart", validate({ body: bulkUpdateCartSchema }), bulkUpdateCart);
router.delete("/deleteProduct/:productId", validate({ params: cartProductIdParams }), deleteProductFromCart);
router.get("/", getAllProductsInCart);

export default router;
