import { NextFunction, Response } from "express";
import { AuthRequest } from "../../middlewares/authenticate.middleware";
import { getBreakdown, getTimeseries } from "../../services/analytics.service";
import { analyticsFilename, buildAnalyticsWorkbook } from "../../services/analyticsExport";
import { sendWorkbook } from "../../lib/excel/write";
import { logger } from "../../lib/logger";
import { AnalyticsQuery } from "../../validation/query.schemas";

// The queries are in services/analytics.service.ts, shared with the Excel export.
// The query (dates, groupBy) is checked by analyticsQuery / analyticsBreakdownQuery in the routes.

// GET /admin/analytics/timeseries?startDate=2024-01-01&endDate=2024-12-31&groupBy=month
export const getAnalyticsTimeseries = async (_req: AuthRequest, res: Response, next: NextFunction) => {
    try {
        const { startDate, endDate, groupBy } = res.locals.query as AnalyticsQuery;
        res.json(await getTimeseries({ startDate, endDate }, groupBy));
    } catch (error) {
        next(error);
    }
};

// GET /admin/analytics/breakdown?startDate=2024-01-01&endDate=2024-12-31
export const getAnalyticsBreakdown = async (_req: AuthRequest, res: Response, next: NextFunction) => {
    try {
        const { startDate, endDate } = res.locals.query as AnalyticsQuery;
        res.json(await getBreakdown({ startDate, endDate }));
    } catch (error) {
        next(error);
    }
};

// GET /admin/analytics/export?startDate=2024-01-01&endDate=2024-12-31&groupBy=month
// The numbers of every chart as an Excel file, with the full lists (EXCEL-TEMPLATES-PLAN.md, Phase 2).
export const exportAnalytics = async (_req: AuthRequest, res: Response, next: NextFunction) => {
    try {
        const { startDate, endDate, groupBy } = res.locals.query as AnalyticsQuery;
        const range = { startDate, endDate };
        const [timeseries, breakdown] = await Promise.all([getTimeseries(range, groupBy), getBreakdown(range, { full: true })]);
        const workbook = buildAnalyticsWorkbook({ range, groupBy, timeseries, breakdown });
        await sendWorkbook(res, analyticsFilename(range, groupBy), workbook);
        logger.info({ event: "excel.export", kind: "analytics", rows: timeseries.timeseries.length }, "Analytics exported");
    } catch (error) {
        next(error);
    }
};
