import { Router } from "express";
import { validate } from "../../middlewares/validate.middleware";
import { adminOrderIdParams, updateOrderStatusSchema } from "../../validation/order.schemas";
import { getAdminOrders, getAdminOrderDetail, updateAdminOrderStatus } from "../../controllers/admin/admin-orders.controller";

// Protected by authenticate + requireRole(Admin) in routes/admin/index.ts
const router = Router();

router.get("/", getAdminOrders);
router.get("/:id", validate({ params: adminOrderIdParams }), getAdminOrderDetail);
router.patch("/:id/status", validate({ params: adminOrderIdParams, body: updateOrderStatusSchema }), updateAdminOrderStatus);

export default router;
