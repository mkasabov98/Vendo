import { z } from "zod";
import { parseOptionSelection } from "../services/catalog/filters";
import { GROUP_BYS } from "../services/analytics.service";

// Query checks for the list and report endpoints (plan B5).
//
// They reject ONLY values that used to crash with a 500. Everything else must keep working as it
// does, because the Angular app relies on it: the storefront sends the literal `sortBy=undefined`
// and an empty `searchString`, and repeats `categories`.
// The controllers keep reading req.query, these schemas only guard it. Where a controller has its own
// checks first (order dates, analytics, dashboard), the guard is there, so their messages stay.

const single = z.string("must be given only once").optional();
const anything = z.unknown().optional();

// A list given as "1,2" or repeated (?x=1&x=2), exactly as the controllers split it.
const numbers = (value: unknown): number[] =>
    !value ? [] : Array.isArray(value) ? value.map(Number) : String(value).split(",").map(Number);

const idList = anything.refine((value) => numbers(value).every(Number.isFinite), "must be a list of numbers");
// The admin list drops what is not a number, so only Infinity gets through to the SQL.
const lenientIdList = anything.refine((value) => numbers(value).filter(Boolean).every(Number.isFinite), "must be a list of numbers");

// MySQL's largest LIMIT / OFFSET is 2^64 - 1.
export const fitsInSql = (n: number) => n >= 0 && n < 2 ** 64;
const parsed = (value: unknown, fallback: number) => parseInt(String(value), 10) || fallback;

// For lists that use pageNumber and itemsPerPage as given.
const paged = <T extends z.ZodRawShape>(defaultSize: number, shape: T) =>
    z.object({ ...shape, pageNumber: anything, itemsPerPage: anything }).superRefine((query: { pageNumber?: unknown; itemsPerPage?: unknown }, ctx) => {
        const size = parsed(query.itemsPerPage, defaultSize);
        const page = parsed(query.pageNumber, 0);
        if (!fitsInSql(size)) ctx.addIssue({ code: "custom", path: ["itemsPerPage"], message: "is out of range" });
        else if (!fitsInSql(page * size)) ctx.addIssue({ code: "custom", path: ["pageNumber"], message: "is out of range" });
    });

// For lists that clamp them (page >= 0, size 1-100): only a huge page can still overflow.
const clamped = <T extends z.ZodRawShape>(shape: T) =>
    z.object({ ...shape, pageNumber: anything, itemsPerPage: anything }).superRefine((query: { pageNumber?: unknown; itemsPerPage?: unknown }, ctx) => {
        const size = Math.min(100, Math.max(1, parsed(query.itemsPerPage, 20)));
        const page = Math.max(0, parsed(query.pageNumber, 0));
        if (!fitsInSql(page * size)) ctx.addIssue({ code: "custom", path: ["pageNumber"], message: "is out of range" });
    });

// Option filters (PART2 Phase 2): JSON { "Size": ["M"] }, at most 3 options / 30 values
const optionSelection = single.refine((value) => parseOptionSelection(value) !== null, 'must be JSON like {"Size":["M","L"]} (at most 3 options, 30 values each)');

export const productsQuery = paged(10, { searchString: single, categories: idList, options: optionSelection }); // GET /app/products
export const filtersQuery = z.object({ searchString: single, categories: idList, options: optionSelection }); // GET /app/products/filters
// GET /app/products/variants (guest cart). Same limit as the guest cart merge (500 lines).
export const variantsQuery = z.object({
    ids: idList.refine((value) => numbers(value).length <= 500, "must be at most 500 ids"),
});
export const adminProductsQuery = paged(20, { searchString: single, categories: lenientIdList }); // GET /app/admin/products
export const adminOrdersQuery = z.object({ search: single }); // GET /app/admin/orders
export const adminCustomersQuery = clamped({ search: single }); // GET /app/admin/users/customers

// Analytics (EXCEL-TEMPLATES-PLAN.md Phase 2): a real calendar date, YYYY-MM-DD. Checked here instead of
// in the controllers, so the JSON endpoints and the export accept exactly the same ranges.
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const isoDate = z
    .string({ error: (issue) => (issue.input === undefined ? "is required" : "must be given only once") })
    .regex(ISO_DATE, "must be a date like 2026-12-31")
    .refine((value) => {
        if (!ISO_DATE.test(value)) return true; // reported by the regex already (zod runs every check)
        const d = new Date(`${value}T00:00:00Z`);
        return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(value); // rejects 2026-02-30
    }, "is not a real date");
const analyticsRange = { startDate: isoDate, endDate: isoDate };
const startBeforeEnd = (query: { startDate: string; endDate: string }) => query.startDate <= query.endDate;
const endAfterStart = { path: ["endDate"], message: "must not be before startDate" };

// GET /app/admin/analytics/breakdown
export const analyticsBreakdownQuery = z.object(analyticsRange).refine(startBeforeEnd, endAfterStart);
// GET /app/admin/analytics/timeseries and /export. groupBy defaults to month (as before).
export const analyticsQuery = z
    .object({
        ...analyticsRange,
        groupBy: z.enum(GROUP_BYS, "must be day, week, month or quarter").default("month"),
    })
    .refine(startBeforeEnd, endAfterStart);
export type AnalyticsQuery = z.infer<typeof analyticsQuery>;

// Stock sheet (EXCEL-TEMPLATES-PLAN.md Phase 5). The download takes the products list's filters, or the
// ids of the selected products; the upload takes dryRun ("Check file") and force (overwrite stock that
// changed since the export).
export const stockExportQuery = z.object({
    searchString: single,
    categories: lenientIdList,
    ids: idList.refine((value) => numbers(value).length <= 1000, "must be at most 1000 ids"),
});
export const stockImportQuery = z.object({
    dryRun: z.enum(["true", "false"]).optional(),
    force: z.enum(["true", "false"]).optional(),
});
export const idsOf = (value: unknown): number[] => numbers(value).filter((n) => Number.isInteger(n) && n > 0);

// Products from Excel (EXCEL-TEMPLATES-PLAN.md Phase 7)
export const productsTemplateQuery = z.object({
    categoryId: z.string().regex(/^\d+$/, "must be a category id").transform(Number).optional(),
});
export const productsImportQuery = z.object({
    dryRun: z.enum(["true", "false"]).optional(),
    skipExisting: z.enum(["true", "false"]).optional(),
    createInactive: z.enum(["true", "false"]).optional(), // default true: review before publishing
});
