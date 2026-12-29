import { QueryTypes } from "sequelize";
import sequelize from "../config/database";

// The numbers of the admin Analytics page, shared by its JSON endpoints and the Excel export
// (EXCEL-TEMPLATES-PLAN.md, Phase 2). Moved from controllers/admin/admin-analytics.controller.ts; the
// queries are unchanged, except that the lists can be asked for in full (the export) instead of the
// top 10 / 20 the charts show.

export const GROUP_BYS = ["day", "week", "month", "quarter"] as const;
export type GroupBy = (typeof GROUP_BYS)[number];

export interface AnalyticsRange {
    startDate: string; // YYYY-MM-DD, inclusive
    endDate: string; // YYYY-MM-DD, inclusive
}

export interface TimeseriesPoint {
    period: string;
    revenue: number;
    orderCount: number;
    profit: number;
    discountAmount: number;
}

export interface Timeseries {
    timeseries: TimeseriesPoint[];
    users: { period: string; newUsers: number }[];
}

export interface Breakdown {
    ordersByStatus: { pending: number; paid: number; shipped: number; delivered: number; cancelled: number };
    revByCategory: { category: string; revenue: number }[];
    topProducts: { productId: number; name: string; category: string; unitsSold: number; revenue: number; profit: number }[];
    revByCountry: { country: string; revenue: number; orderCount: number }[];
    marginByCategory: { category: string; marginPct: number; profit: number; revenue: number }[];
    discountStatus: { used: number; activeUnused: number; expiredUnused: number };
}

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- raw SQL rows

const select = (sql: string, replacements: Record<string, string | number>) => sequelize.query<Row>(sql, { replacements, type: QueryTypes.SELECT });

function buildGroupExpr(alias: string, groupBy: GroupBy): string {
    const col = `\`${alias}\`.\`createdAt\``;
    switch (groupBy) {
        case "day":
            return `DATE(${col})`;
        case "week":
            return `YEARWEEK(${col}, 1)`;
        case "month":
            return `DATE_FORMAT(${col}, '%Y-%m')`;
        case "quarter":
            return `CONCAT(YEAR(${col}), '-Q', QUARTER(${col}))`;
        default:
            return `DATE_FORMAT(${col}, '%Y-%m')`;
    }
}

// Revenue, orders, profit and discounts per period, and new customers per period.
export async function getTimeseries(range: AnalyticsRange, groupBy: GroupBy): Promise<Timeseries> {
    const orderExpr = buildGroupExpr("o", groupBy);
    const userExpr = buildGroupExpr("u", groupBy);
    const repl = { startDate: range.startDate, endDate: range.endDate };

    const [revenueRows, profitRows, userRows, discountRows] = await Promise.all([
        select(
            `SELECT ${orderExpr} AS period,
                    ROUND(SUM(o.totalAmount), 2) AS revenue,
                    COUNT(*) AS orderCount
             FROM Orders o
             WHERE DATE(o.createdAt) BETWEEN DATE(:startDate) AND DATE(:endDate)
               AND o.status NOT IN (0, 4)
             GROUP BY period ORDER BY period ASC`,
            repl,
        ),
        select(
            `SELECT ${orderExpr} AS period,
                    ROUND(SUM((op.priceAtPurchase - op.supplyPriceAtPurchase) * op.quantity), 2) AS profit
             FROM Orders o
             JOIN OrderProducts op ON op.orderId = o.id
             JOIN Products p ON p.id = op.productId
             WHERE DATE(o.createdAt) BETWEEN DATE(:startDate) AND DATE(:endDate)
               AND o.status NOT IN (0, 4)
             GROUP BY period ORDER BY period ASC`,
            repl,
        ),
        select(
            `SELECT ${userExpr} AS period, COUNT(*) AS newUsers
             FROM Users u
             WHERE DATE(u.createdAt) BETWEEN DATE(:startDate) AND DATE(:endDate)
               AND u.role = 0
             GROUP BY period ORDER BY period ASC`,
            repl,
        ),
        select(
            `SELECT ${orderExpr} AS period,
                    ROUND(SUM(o.discountAmount), 2) AS discountAmount
             FROM Orders o
             WHERE DATE(o.createdAt) BETWEEN DATE(:startDate) AND DATE(:endDate)
               AND o.discountCodeId IS NOT NULL AND o.discountAmount > 0
             GROUP BY period ORDER BY period ASC`,
            repl,
        ),
    ]);

    const revenueMap = new Map(revenueRows.map((r) => [String(r.period), r]));
    const profitMap = new Map(profitRows.map((p) => [String(p.period), p]));
    const discountMap = new Map(discountRows.map((d) => [String(d.period), d]));
    const allOrderPeriods = [...new Set([...revenueRows.map((r) => String(r.period)), ...profitRows.map((p) => String(p.period))])].sort();

    const timeseries = allOrderPeriods.map((period) => ({
        period,
        revenue: parseFloat(revenueMap.get(period)?.revenue ?? "0") || 0,
        orderCount: parseInt(revenueMap.get(period)?.orderCount ?? "0", 10),
        profit: parseFloat(profitMap.get(period)?.profit ?? "0") || 0,
        discountAmount: parseFloat(discountMap.get(period)?.discountAmount ?? "0") || 0,
    }));

    const users = userRows.map((u) => ({ period: String(u.period), newUsers: parseInt(u.newUsers, 10) }));
    return { timeseries, users };
}

// How many rows the charts show. `full: true` (the export) returns every row instead.
const CHART_LIMITS = { categories: 10, products: 10, countries: 20 };

export async function getBreakdown(range: AnalyticsRange, options: { full?: boolean } = {}): Promise<Breakdown> {
    const repl = { startDate: range.startDate, endDate: range.endDate, ...CHART_LIMITS };
    const limit = (name: keyof typeof CHART_LIMITS) => (options.full ? "" : `LIMIT :${name}`);
    const dateF = `DATE(o.createdAt) BETWEEN DATE(:startDate) AND DATE(:endDate) AND o.status NOT IN (0, 4)`;

    const [statusRows, revByCategory, topProducts, revByCountry, marginByCategory, discountStatusRows] = await Promise.all([
        select(
            `SELECT status, COUNT(*) AS count FROM Orders
             WHERE DATE(createdAt) BETWEEN DATE(:startDate) AND DATE(:endDate)
             GROUP BY status`,
            repl,
        ),
        select(
            `SELECT pc.categoryName AS category,
                    ROUND(SUM(op.quantity * op.priceAtPurchase), 2) AS revenue
             FROM Orders o
             JOIN OrderProducts op ON op.orderId = o.id
             JOIN Products p ON p.id = op.productId
             JOIN ProductCategories pc ON pc.id = p.productCategoryId
             WHERE ${dateF} GROUP BY pc.id, pc.categoryName ORDER BY revenue DESC ${limit("categories")}`,
            repl,
        ),
        select(
            `SELECT op.productId, p.name, pc.categoryName AS category,
                    CAST(SUM(op.quantity) AS UNSIGNED) AS unitsSold,
                    ROUND(SUM(op.quantity * op.priceAtPurchase), 2) AS revenue,
                    ROUND(SUM((op.priceAtPurchase - op.supplyPriceAtPurchase) * op.quantity), 2) AS profit
             FROM Orders o
             JOIN OrderProducts op ON op.orderId = o.id
             JOIN Products p ON p.id = op.productId
             LEFT JOIN ProductCategories pc ON pc.id = p.productCategoryId
             WHERE ${dateF}
             GROUP BY op.productId, p.name, pc.categoryName
             ORDER BY profit DESC ${limit("products")}`,
            repl,
        ),
        select(
            `SELECT shippingCountry AS country,
                    ROUND(SUM(totalAmount), 2) AS revenue,
                    COUNT(*) AS orderCount
             FROM Orders
             WHERE DATE(createdAt) BETWEEN DATE(:startDate) AND DATE(:endDate)
               AND status NOT IN (0, 4)
               AND shippingCountry IS NOT NULL AND shippingCountry != ''
             GROUP BY shippingCountry ORDER BY revenue DESC ${limit("countries")}`,
            repl,
        ),
        select(
            `SELECT pc.categoryName AS category,
                    ROUND(SUM((op.priceAtPurchase - op.supplyPriceAtPurchase) * op.quantity)
                          / NULLIF(SUM(op.quantity * op.priceAtPurchase), 0) * 100, 1) AS marginPct,
                    ROUND(SUM((op.priceAtPurchase - op.supplyPriceAtPurchase) * op.quantity), 2) AS profit,
                    ROUND(SUM(op.quantity * op.priceAtPurchase), 2) AS revenue
             FROM Orders o
             JOIN OrderProducts op ON op.orderId = o.id
             JOIN Products p ON p.id = op.productId
             JOIN ProductCategories pc ON pc.id = p.productCategoryId
             WHERE ${dateF}
             GROUP BY pc.id, pc.categoryName ORDER BY marginPct DESC ${limit("categories")}`,
            repl,
        ),
        select(
            // Promotions (PROMOTIONS-PLAN.md): uses come from DiscountRedemptions, so shared codes
            // (one code, many uses) are counted too; the legacy DiscountCodes.used flag only covers
            // personal codes.
            //   usedCount    = paid uses of any code, by order date (refunded orders excluded)
            //   activeCount  = personal codes issued in the period, not used, not expired
            //   expiredCount = personal codes issued in the period that expired unused
            `SELECT
                (SELECT COUNT(*) FROM DiscountRedemptions r JOIN Orders o ON o.id = r.orderId
                  WHERE r.status = 'consumed' AND o.status IN (1, 2, 3)
                    AND DATE(o.createdAt) BETWEEN DATE(:startDate) AND DATE(:endDate)) AS usedCount,
                SUM(CASE WHEN dc.expirationDate IS NULL OR dc.expirationDate >= UTC_TIMESTAMP() THEN 1 ELSE 0 END) AS activeCount,
                SUM(CASE WHEN dc.expirationDate < UTC_TIMESTAMP() THEN 1 ELSE 0 END) AS expiredCount
             FROM DiscountCodes dc
             WHERE dc.userId IS NOT NULL
               AND DATE(dc.createdAt) BETWEEN DATE(:startDate) AND DATE(:endDate)
               AND NOT EXISTS (SELECT 1 FROM DiscountRedemptions r
                                WHERE r.discountCodeId = dc.id AND r.status IN ('reserved', 'consumed'))`,
            repl,
        ),
    ]);

    const ordersByStatus = { pending: 0, paid: 0, shipped: 0, delivered: 0, cancelled: 0 };
    const statusKey: Record<number, keyof typeof ordersByStatus> = { 0: "pending", 1: "paid", 2: "shipped", 3: "delivered", 4: "cancelled" };
    statusRows.forEach((r) => {
        const k = statusKey[Number(r.status)];
        if (k) ordersByStatus[k] = parseInt(r.count, 10);
    });

    const dsr = discountStatusRows[0] ?? {};
    return {
        ordersByStatus,
        revByCategory: revByCategory.map((r) => ({ category: r.category, revenue: parseFloat(r.revenue) || 0 })),
        topProducts: topProducts.map((p) => ({
            productId: p.productId,
            name: p.name,
            category: p.category ?? "",
            unitsSold: parseInt(p.unitsSold, 10),
            revenue: parseFloat(p.revenue) || 0,
            profit: parseFloat(p.profit) || 0,
        })),
        revByCountry: revByCountry.map((r) => ({
            country: r.country,
            revenue: parseFloat(r.revenue) || 0,
            orderCount: parseInt(r.orderCount, 10),
        })),
        marginByCategory: marginByCategory.map((m) => ({
            category: m.category,
            marginPct: parseFloat(m.marginPct) || 0,
            profit: parseFloat(m.profit) || 0,
            revenue: parseFloat(m.revenue) || 0,
        })),
        discountStatus: {
            used: parseInt(dsr.usedCount ?? 0, 10),
            activeUnused: parseInt(dsr.activeCount ?? 0, 10),
            expiredUnused: parseInt(dsr.expiredCount ?? 0, 10),
        },
    };
}
