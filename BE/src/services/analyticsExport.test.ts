import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { analyticsQuery, analyticsBreakdownQuery } from "../validation/query.schemas";
import { Breakdown, Timeseries } from "./analytics.service";
import { analyticsFilename, buildAnalyticsWorkbook, formatPeriod, pct, periodRows, totalsOf } from "./analyticsExport";

const timeseries: Timeseries = {
    timeseries: [
        { period: "202545", revenue: 0.1, orderCount: 1, profit: 0.05, discountAmount: 0 },
        { period: "202544", revenue: 100.2, orderCount: 2, profit: 40.1, discountAmount: 5 },
    ],
    users: [
        { period: "202544", newUsers: 3 },
        { period: "202546", newUsers: 1 }, // new users, but no orders that week
    ],
};

const breakdown: Breakdown = {
    ordersByStatus: { pending: 1, paid: 2, shipped: 0, delivered: 5, cancelled: 2 },
    revByCategory: [],
    topProducts: [
        { productId: 7, name: "Mug", category: "Home", unitsSold: 4, revenue: 40, profit: 30 },
        { productId: 3, name: "Tee", category: "Clothing", unitsSold: 2, revenue: 60.3, profit: 20 },
    ],
    revByCountry: [{ country: "Germany", revenue: 100.3, orderCount: 3 }],
    marginByCategory: [
        { category: "Home", marginPct: 75, profit: 30, revenue: 40 },
        { category: "Clothing", marginPct: 33.2, profit: 20, revenue: 60.3 },
    ],
    discountStatus: { used: 4, activeUnused: 2, expiredUnused: 1 },
};

// The values of a sheet, header row first
const values = (ws: ExcelJS.Worksheet) => ws.getSheetValues().slice(1).map((row) => (row as unknown[]).slice(1));

describe("formatPeriod", () => {
    it("makes weeks readable and keeps the others", () => {
        expect(formatPeriod("202544", "week")).toBe("2025-W44");
        expect(formatPeriod("202501", "week")).toBe("2025-W01");
        expect(formatPeriod("2025-11-02", "day")).toBe("2025-11-02");
        expect(formatPeriod("2025-11", "month")).toBe("2025-11");
        expect(formatPeriod("2025-Q4", "quarter")).toBe("2025-Q4");
    });
});

describe("periodRows / totalsOf / pct", () => {
    it("merges orders and new users by period, sorted, including periods with users only", () => {
        expect(periodRows(timeseries).map((r) => [r.period, r.orderCount, r.newUsers])).toEqual([
            ["202544", 2, 3],
            ["202545", 1, 0],
            ["202546", 0, 1],
        ]);
    });

    it("sums money in cents", () => {
        expect(totalsOf(periodRows(timeseries))).toEqual({ revenue: 100.3, profit: 40.15, orders: 3, discounts: 5, newUsers: 4 });
    });

    it("pct is empty (null) when the whole is 0", () => {
        expect(pct(1, 3)).toBe(33.3);
        expect(pct(5, 0)).toBeNull();
    });
});

describe("buildAnalyticsWorkbook", () => {
    const generatedAt = new Date("2026-12-29T10:00:00Z");
    const wb = buildAnalyticsWorkbook({ range: { startDate: "2025-10-27", endDate: "2025-11-16" }, groupBy: "week", timeseries, breakdown, generatedAt });
    const sheet = (name: string) => wb.getWorksheet(name)!;

    it("has the seven sheets in order", () => {
        expect(wb.worksheets.map((w) => w.name)).toEqual(["Summary", "Over time", "Orders by status", "Categories", "Products", "Countries", "Discount codes"]);
    });

    it("Summary: the range and the totals, each with its own format", () => {
        const rows = values(sheet("Summary"));
        const find = (item: string) => rows.find((r) => r[0] === item)?.[1];
        expect(find("From")).toBe("2025-10-27");
        expect(find("Grouped by")).toBe("Week");
        expect(find("Generated (UTC)")).toEqual(generatedAt);
        expect(find("Revenue")).toBe(100.3);
        expect(find("Margin %")).toBe(40);
        expect(find("Orders")).toBe(3);
        expect(find("Average order value")).toBe(33.43);
        expect(find("New customers")).toBe(4);
        const revenueRow = rows.findIndex((r) => r[0] === "Revenue") + 1;
        expect(sheet("Summary").getCell(revenueRow, 2).numFmt).toBe("#,##0.00");
    });

    it("Over time: one row per period, with margin and average order value", () => {
        expect(values(sheet("Over time"))).toEqual([
            ["Week", "Revenue", "Profit", "Margin %", "Orders", "Avg order value", "Discounts", "New users"],
            ["2025-W44", 100.2, 40.1, 40, 2, 50.1, 5, 3],
            ["2025-W45", 0.1, 0.05, 50, 1, 0.1, 0, 0],
            ["2025-W46", 0, 0, undefined, 0, undefined, 0, 1], // no revenue: margin and AOV are empty, not 0
        ]);
    });

    it("Orders by status: every status with its share", () => {
        expect(values(sheet("Orders by status")).slice(1)).toEqual([
            ["Pending", 1, 10],
            ["Paid", 2, 20],
            ["Shipped", 0, 0],
            ["Delivered", 5, 50],
            ["Cancelled", 2, 20],
        ]);
    });

    it("Categories, Products, Countries: full lists, largest revenue first", () => {
        expect(values(sheet("Categories")).slice(1)).toEqual([
            ["Clothing", 60.3, 20, 33.2],
            ["Home", 40, 30, 75],
        ]);
        expect(values(sheet("Products")).slice(1)).toEqual([
            [3, "Tee", "Clothing", 2, 60.3, 20, 33.2],
            [7, "Mug", "Home", 4, 40, 30, 75],
        ]);
        expect(values(sheet("Countries")).slice(1)).toEqual([["Germany", 3, 100.3, 33.43]]);
    });

    it("Discount codes: the three counters with what they mean", () => {
        expect(values(sheet("Discount codes")).slice(1).map((r) => r.slice(0, 2))).toEqual([
            ["Redeemed", 4],
            ["Active", 2],
            ["Expired unused", 1],
        ]);
    });

    it("names the file after the range and grouping", () => {
        expect(analyticsFilename({ startDate: "2025-01-01", endDate: "2025-12-31" }, "month")).toBe("analytics_2025-01-01_2025-12-31_month.xlsx");
    });
});

describe("analyticsQuery", () => {
    const parse = (query: object) => analyticsQuery.safeParse(query);
    const messages = (query: object) => parse(query).error?.issues.map((i) => `${i.path.join(".")}: ${i.message}`);

    it("accepts a range, groupBy defaults to month", () => {
        expect(parse({ startDate: "2025-01-01", endDate: "2025-12-31" }).data).toEqual({ startDate: "2025-01-01", endDate: "2025-12-31", groupBy: "month" });
        expect(parse({ startDate: "2025-01-01", endDate: "2025-01-01", groupBy: "day" }).success).toBe(true);
    });

    it("rejects missing, repeated, malformed and impossible dates", () => {
        expect(messages({ endDate: "2025-12-31" })).toEqual(["startDate: is required"]);
        expect(messages({ startDate: ["2025-01-01", "2025-01-02"], endDate: "2025-12-31" })).toEqual(["startDate: must be given only once"]);
        expect(messages({ startDate: "1/1/2025", endDate: "2025-12-31" })).toEqual(["startDate: must be a date like 2026-12-31"]);
        expect(messages({ startDate: "2025-02-30", endDate: "2025-12-31" })).toEqual(["startDate: is not a real date"]);
    });

    it("rejects an end before the start and an unknown grouping", () => {
        expect(messages({ startDate: "2025-12-31", endDate: "2025-01-01" })).toEqual(["endDate: must not be before startDate"]);
        expect(messages({ startDate: "2025-01-01", endDate: "2025-12-31", groupBy: "year" })).toEqual(["groupBy: must be day, week, month or quarter"]);
    });

    it("the breakdown takes no groupBy", () => {
        expect(analyticsBreakdownQuery.safeParse({ startDate: "2025-01-01", endDate: "2025-12-31" }).success).toBe(true);
    });
});
