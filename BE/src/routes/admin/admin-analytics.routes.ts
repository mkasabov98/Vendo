import { Router } from "express";
import { getAnalyticsTimeseries, getAnalyticsBreakdown } from "../../controllers/admin/admin-analytics.controller";

// Protected by authenticate + requireRole(Admin) in routes/admin/index.ts
const router = Router();

router.get("/timeseries", getAnalyticsTimeseries);
router.get("/breakdown", getAnalyticsBreakdown);

export default router;
