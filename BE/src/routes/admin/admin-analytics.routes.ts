import { Router } from "express";
import { getAnalyticsTimeseries, getAnalyticsBreakdown, exportAnalytics } from "../../controllers/admin/admin-analytics.controller";
import { validate } from "../../middlewares/validate.middleware";
import { exportLimiter } from "../../middlewares/rateLimit.middleware";
import { analyticsBreakdownQuery, analyticsQuery } from "../../validation/query.schemas";

// Protected by authenticate + requireRole(Admin) in routes/admin/index.ts
const router = Router();

router.get("/timeseries", validate({ query: analyticsQuery }), getAnalyticsTimeseries);
router.get("/breakdown", validate({ query: analyticsBreakdownQuery }), getAnalyticsBreakdown);
router.get("/export", exportLimiter, validate({ query: analyticsQuery }), exportAnalytics);

export default router;
