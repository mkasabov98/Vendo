import ExcelJS from "exceljs";
import { ColumnDef, NUMBER_FORMATS } from "../lib/excel/columns";
import { addSheet } from "../lib/excel/write";
import { AnalyticsRange, Breakdown, GroupBy, Timeseries } from "./analytics.service";

// The Excel export of the admin Analytics page (EXCEL-TEMPLATES-PLAN.md, Phase 2).
// The numbers behind every chart for the chosen range, as data (exceljs cannot create charts).
// The lists are complete (every category / product / country), not the top 10 / 20 of the charts.
//
//   Summary · Over time · Orders by status · Categories · Products · Countries · Discount codes

// ── Small helpers ────────────────────────────────────────────────────────────────────────────────

// Sums money in cents, so 0.1 + 0.2 stays 0.3
const sumMoney = (values: number[]) => values.reduce((total, v) => total + Math.round(v * 100), 0) / 100;
const round1 = (n: number) => Math.round(n * 10) / 10;
// Percentage of part in whole, one decimal; null (an empty cell) when the whole is 0
export const pct = (part: number, whole: number): number | null => (whole ? round1((part / whole) * 100) : null);
const perOrder = (amount: number, orders: number): number | null => (orders ? Math.round((amount / orders) * 100) / 100 : null);

const GROUP_LABELS: Record<GroupBy, string> = { day: "Day", week: "Week", month: "Month", quarter: "Quarter" };

// The periods as the SQL returns them, written so Excel sorts them right and people can read them:
//   day "2025-11-02" | week "202544" -> "2025-W44" (ISO weeks) | month "2025-11" | quarter "2025-Q4"
export function formatPeriod(period: string, groupBy: GroupBy): string {
    if (groupBy === "week" && /^\d{6}$/.test(period)) return `${period.slice(0, 4)}-W${period.slice(4)}`;
    if (groupBy === "day") return period.slice(0, 10);
    return period;
}

// ── Rows ─────────────────────────────────────────────────────────────────────────────────────────

export interface PeriodRow {
    period: string;
    revenue: number;
    profit: number;
    orderCount: number;
    discountAmount: number;
    newUsers: number;
}

// One row per period. Periods with new users but no orders are included (with 0 orders), as the
// "New User Registrations" chart shows them too.
export function periodRows(data: Timeseries): PeriodRow[] {
    const byPeriod = new Map<string, PeriodRow>();
    const row = (period: string) => {
        let r = byPeriod.get(period);
        if (!r) byPeriod.set(period, (r = { period, revenue: 0, profit: 0, orderCount: 0, discountAmount: 0, newUsers: 0 }));
        return r;
    };
    for (const p of data.timeseries) Object.assign(row(p.period), { revenue: p.revenue, profit: p.profit, orderCount: p.orderCount, discountAmount: p.discountAmount });
    for (const u of data.users) row(u.period).newUsers = u.newUsers;
    return [...byPeriod.values()].sort((a, b) => a.period.localeCompare(b.period));
}

export interface Totals {
    revenue: number;
    profit: number;
    orders: number;
    discounts: number;
    newUsers: number;
}

export function totalsOf(rows: PeriodRow[]): Totals {
    return {
        revenue: sumMoney(rows.map((r) => r.revenue)),
        profit: sumMoney(rows.map((r) => r.profit)),
        orders: rows.reduce((n, r) => n + r.orderCount, 0),
        discounts: sumMoney(rows.map((r) => r.discountAmount)),
        newUsers: rows.reduce((n, r) => n + r.newUsers, 0),
    };
}

// ── Sheets ───────────────────────────────────────────────────────────────────────────────────────

const overTimeColumns = (groupBy: GroupBy): ColumnDef<PeriodRow>[] => [
    { key: "period", header: GROUP_LABELS[groupBy], kind: "text", width: 12, get: (r) => formatPeriod(r.period, groupBy) },
    { key: "revenue", header: "Revenue", kind: "money" },
    { key: "profit", header: "Profit", kind: "money" },
    { key: "margin", header: "Margin %", kind: "percent", get: (r) => pct(r.profit, r.revenue) },
    { key: "orderCount", header: "Orders", kind: "int" },
    { key: "aov", header: "Avg order value", kind: "money", get: (r) => perOrder(r.revenue, r.orderCount) },
    { key: "discountAmount", header: "Discounts", kind: "money" },
    { key: "newUsers", header: "New users", kind: "int" },
];

interface StatusRow {
    status: string;
    orders: number;
    share: number | null;
}
const STATUS_COLUMNS: ColumnDef<StatusRow>[] = [
    { key: "status", header: "Status", kind: "text", width: 14 },
    { key: "orders", header: "Orders", kind: "int" },
    { key: "share", header: "Share", kind: "percent" },
];

type CategoryRow = Breakdown["marginByCategory"][number];
const CATEGORY_COLUMNS: ColumnDef<CategoryRow>[] = [
    { key: "category", header: "Category", kind: "text", width: 26 },
    { key: "revenue", header: "Revenue", kind: "money" },
    { key: "profit", header: "Profit", kind: "money" },
    { key: "marginPct", header: "Margin %", kind: "percent" },
];

type ProductRow = Breakdown["topProducts"][number];
const PRODUCT_COLUMNS: ColumnDef<ProductRow>[] = [
    { key: "productId", header: "Product ID", kind: "int" },
    { key: "name", header: "Product", kind: "text", width: 36 },
    { key: "category", header: "Category", kind: "text", width: 22 },
    { key: "unitsSold", header: "Units sold", kind: "int" },
    { key: "revenue", header: "Revenue", kind: "money" },
    { key: "profit", header: "Profit", kind: "money" },
    { key: "margin", header: "Margin %", kind: "percent", get: (p) => pct(p.profit, p.revenue) },
];

type CountryRow = Breakdown["revByCountry"][number];
const COUNTRY_COLUMNS: ColumnDef<CountryRow>[] = [
    { key: "country", header: "Country", kind: "text", width: 22 },
    { key: "orderCount", header: "Orders", kind: "int" },
    { key: "revenue", header: "Revenue", kind: "money" },
    { key: "aov", header: "Avg order value", kind: "money", get: (c) => perOrder(c.revenue, c.orderCount) },
];

interface CodeRow {
    status: string;
    codes: number;
    meaning: string;
}
const CODE_COLUMNS: ColumnDef<CodeRow>[] = [
    { key: "status", header: "Status", kind: "text", width: 16 },
    { key: "codes", header: "Codes", kind: "int" },
    { key: "meaning", header: "Meaning", kind: "text", width: 80 },
];

interface SummaryRow {
    item: string;
    value: string | number | Date | null;
    format?: string; // number format of the value cell
}
const SUMMARY_COLUMNS: ColumnDef<SummaryRow>[] = [
    { key: "item", header: "Item", kind: "text", width: 28 },
    { key: "value", header: "Value", kind: "any", width: 26 },
];

const money = NUMBER_FORMATS.money;
const percent = NUMBER_FORMATS.percent;

export interface AnalyticsExportInput {
    range: AnalyticsRange;
    groupBy: GroupBy;
    timeseries: Timeseries;
    breakdown: Breakdown; // with the full lists (getBreakdown(range, { full: true }))
    generatedAt?: Date;
}

export function buildAnalyticsWorkbook(input: AnalyticsExportInput): ExcelJS.Workbook {
    const { range, groupBy, breakdown } = input;
    const rows = periodRows(input.timeseries);
    const totals = totalsOf(rows);
    const workbook = new ExcelJS.Workbook();
    workbook.creator = "Vendo";
    workbook.created = input.generatedAt ?? new Date();

    // 1. Summary. Revenue, profit and orders count paid / shipped / delivered orders (as the charts do).
    const summary = addSheet(workbook, "Summary", SUMMARY_COLUMNS);
    const summaryRows: SummaryRow[] = [
        { item: "Report", value: "Vendo analytics" },
        { item: "From", value: range.startDate },
        { item: "To", value: range.endDate },
        { item: "Grouped by", value: GROUP_LABELS[groupBy] },
        { item: "Generated (UTC)", value: workbook.created, format: NUMBER_FORMATS.date },
        { item: "Revenue", value: totals.revenue, format: money },
        { item: "Profit", value: totals.profit, format: money },
        { item: "Margin %", value: pct(totals.profit, totals.revenue), format: percent },
        { item: "Orders", value: totals.orders, format: NUMBER_FORMATS.int },
        { item: "Average order value", value: perOrder(totals.revenue, totals.orders), format: money },
        { item: "Discounts given", value: totals.discounts, format: money },
        { item: "New customers", value: totals.newUsers, format: NUMBER_FORMATS.int },
    ];
    for (const r of summaryRows) {
        const row = summary.add(r);
        if (r.format) row.getCell(2).numFmt = r.format;
        row.getCell(2).alignment = { horizontal: "left" };
    }
    const note = summary.add({ item: "Note", value: "Revenue, profit and orders count paid, shipped and delivered orders. Pending and cancelled orders are left out." });
    note.getCell(2).alignment = { wrapText: true, vertical: "top" };
    summary.sheet.getColumn(2).width = 60;

    // 2. Over time
    const overTime = addSheet(workbook, "Over time", overTimeColumns(groupBy));
    rows.forEach((r) => overTime.add(r));

    // 3. Orders by status (every status, including pending and cancelled)
    const statusCounts = breakdown.ordersByStatus;
    const allOrders = Object.values(statusCounts).reduce((n, c) => n + c, 0);
    const statuses = addSheet(workbook, "Orders by status", STATUS_COLUMNS);
    (
        [
            ["Pending", statusCounts.pending],
            ["Paid", statusCounts.paid],
            ["Shipped", statusCounts.shipped],
            ["Delivered", statusCounts.delivered],
            ["Cancelled", statusCounts.cancelled],
        ] as const
    ).forEach(([status, orders]) => statuses.add({ status, orders, share: pct(orders, allOrders) }));

    // 4-6. Categories, products, countries: largest revenue first
    const byRevenue = <T extends { revenue: number }>(list: T[]) => [...list].sort((a, b) => b.revenue - a.revenue);
    const categories = addSheet(workbook, "Categories", CATEGORY_COLUMNS);
    byRevenue(breakdown.marginByCategory).forEach((c) => categories.add(c));
    const products = addSheet(workbook, "Products", PRODUCT_COLUMNS);
    byRevenue(breakdown.topProducts).forEach((p) => products.add(p));
    const countries = addSheet(workbook, "Countries", COUNTRY_COLUMNS);
    byRevenue(breakdown.revByCountry).forEach((c) => countries.add(c));

    // 7. Discount codes (the "Discount Code Status" chart)
    const codes = addSheet(workbook, "Discount codes", CODE_COLUMNS);
    codes.add({ status: "Redeemed", codes: breakdown.discountStatus.used, meaning: "Uses of any code in paid orders placed in the period (refunded orders left out)" });
    codes.add({ status: "Active", codes: breakdown.discountStatus.activeUnused, meaning: "Personal codes issued in the period, not used yet and not expired" });
    codes.add({ status: "Expired unused", codes: breakdown.discountStatus.expiredUnused, meaning: "Personal codes issued in the period that expired without being used" });

    return workbook;
}

// "analytics_2026-01-01_2026-12-29_month.xlsx"
export const analyticsFilename = (range: AnalyticsRange, groupBy: GroupBy) => `analytics_${range.startDate}_${range.endDate}_${groupBy}.xlsx`;
