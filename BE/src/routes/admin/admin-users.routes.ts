import { Router } from "express";
import { validate } from "../../middlewares/validate.middleware";
import { customerIdParams } from "../../validation/order.schemas";
import { getAdminCustomers, getCustomerOrders, getAdminAdmins, exportAdminCustomers } from "../../controllers/admin/admin-users.controller";
import { adminCustomersQuery } from "../../validation/query.schemas";
import { exportLimiter } from "../../middlewares/rateLimit.middleware";

// Protected by authenticate + requireRole(Admin) in routes/admin/index.ts
const router = Router();

router.get("/customers", validate({ query: adminCustomersQuery }), getAdminCustomers);
// Before "/customers/:id/...": a static path
router.get("/customers/export", exportLimiter, validate({ query: adminCustomersQuery }), exportAdminCustomers);
router.get("/customers/:id/orders", validate({ params: customerIdParams }), getCustomerOrders);
router.get("/admins", getAdminAdmins);

export default router;
