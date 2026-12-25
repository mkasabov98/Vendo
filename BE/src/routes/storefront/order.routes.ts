import { Router } from "express";
import { authenticate, requireRole } from "../../middlewares/authenticate.middleware";
import { validate } from "../../middlewares/validate.middleware";
import { UserRoles } from "../../enums/user-enums.enum";
import { orderIdParams } from "../../validation/order.schemas";
import { getUserOrders, cancelOrder } from "../../controllers/storefront/order.controller";

const router = Router();

// Customer-only router (the Stripe webhook is mounted separately in app.ts)
router.use(authenticate, requireRole(UserRoles.User));

router.get("/", getUserOrders);
router.patch("/:orderId/cancel", validate({ params: orderIdParams }), cancelOrder);

export default router;
