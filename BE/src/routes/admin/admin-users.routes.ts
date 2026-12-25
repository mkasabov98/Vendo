import { Router } from "express";
import { validate } from "../../middlewares/validate.middleware";
import { customerIdParams } from "../../validation/order.schemas";
import { getAdminCustomers, getCustomerOrders, getAdminAdmins } from "../../controllers/admin/admin-users.controller";

// Protected by authenticate + requireRole(Admin) in routes/admin/index.ts
const router = Router();

router.get("/customers", getAdminCustomers);
router.get("/customers/:id/orders", validate({ params: customerIdParams }), getCustomerOrders);
router.get("/admins", getAdminAdmins);

export default router;
