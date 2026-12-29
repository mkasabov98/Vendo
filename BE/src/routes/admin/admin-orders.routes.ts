import { Router } from "express";
import { validate } from "../../middlewares/validate.middleware";
import { adminOrderIdParams, updateOrderStatusSchema } from "../../validation/order.schemas";
import { getAdminOrders, getAdminOrderDetail, updateAdminOrderStatus, exportAdminOrders } from "../../controllers/admin/admin-orders.controller";
import { adminOrdersQuery } from "../../validation/query.schemas";
import { exportLimiter } from "../../middlewares/rateLimit.middleware";

// Protected by authenticate + requireRole(Admin) in routes/admin/index.ts
const router = Router();

router.get("/", validate({ query: adminOrdersQuery }), getAdminOrders);
// Before "/:id", which would otherwise take "export" as an id
router.get("/export", exportLimiter, validate({ query: adminOrdersQuery }), exportAdminOrders);
router.get("/:id", validate({ params: adminOrderIdParams }), getAdminOrderDetail);
router.patch("/:id/status", validate({ params: adminOrderIdParams, body: updateOrderStatusSchema }), updateAdminOrderStatus);

export default router;
