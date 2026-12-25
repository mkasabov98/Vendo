import { Router } from "express";
import { getDashboardStats } from "../../controllers/admin/admin-dashboard.controller";

// Protected by authenticate + requireRole(Admin) in routes/admin/index.ts
const router = Router();

router.get("/", getDashboardStats);

export default router;
