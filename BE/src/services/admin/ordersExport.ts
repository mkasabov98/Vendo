import ExcelJS from "exceljs";
import { QueryTypes } from "sequelize";
import sequelize from "../../config/database";
import { OrderStatuses } from "../../enums/order-enums.enum";
import { ColumnDef } from "../../lib/excel/columns";
import { addSheet } from "../../lib/excel/write";
import { OrdersFilter } from "./ordersQuery";

// The Excel export of the admin orders list (EXCEL-TEMPLATES-PLAN.md, Phase 1).
// Two sheets: "Orders" (one row per order) and "Order lines" (one row per product in an order).
// The lines use what was stored at checkout (name, variant, SKU, prices), so the export stays right
// after products are renamed, repriced or deleted.

export const MAX_EXPORT_ORDERS = 50_000;
const CHUNK = 1_000;

const statusLabel = (status: number | string) => OrderStatuses[Number(status)] ?? String(status);
const cents = (value: string | number | null) => (value === null ? 0 : Math.round(Number(value) * 100));

// ── Rows ─────────────────────────────────────────────────────────────────────────────────────────

export interface OrderRow {
    id: number;
    createdAt: Date;
    email: string;
    status: number;
    items: string | number;
    totalAmount: string;
    discountAmount: string | null;
    discountCode: string | null;
    shippingCountry: string;
    shippingCity: string;
    shippingAddress: string;
}

export interface LineRow {
    orderId: number;
    createdAt: Date;
    status: number;
    productName: string;
    variantLabel: string | null;
    sku: string | null;
    quantity: number;
    priceAtPurchase: string;
    supplyPriceAtPurchase: string;
}

export const ORDER_COLUMNS: ColumnDef<OrderRow>[] = [
    { key: "id", header: "Order ID", kind: "int" },
    { key: "createdAt", header: "Date (UTC)", kind: "date" },
    { key: "email", header: "Customer email", kind: "text", width: 30 },
    { key: "status", header: "Status", kind: "text", width: 12, get: (o) => statusLabel(o.status) },
    { key: "items", header: "Items", kind: "int" },
    // Orders store the total after the discount; there is no shipping fee
    { key: "subtotal", header: "Subtotal", kind: "money", get: (o) => (cents(o.totalAmount) + cents(o.discountAmount)) / 100 },
    { key: "discountAmount", header: "Discount", kind: "money", get: (o) => o.discountAmount ?? 0 },
    { key: "discountCode", header: "Discount code", kind: "text", width: 18 },
    { key: "totalAmount", header: "Total", kind: "money" },
    { key: "shippingCountry", header: "Country", kind: "text", width: 16 },
    { key: "shippingCity", header: "City", kind: "text", width: 16 },
    { key: "shippingAddress", header: "Address", kind: "text", width: 36 },
];

export const LINE_COLUMNS: ColumnDef<LineRow>[] = [
    { key: "orderId", header: "Order ID", kind: "int" },
    { key: "createdAt", header: "Date (UTC)", kind: "date" },
    { key: "status", header: "Status", kind: "text", width: 12, get: (l) => statusLabel(l.status) },
    { key: "productName", header: "Product", kind: "text", width: 32 },
    { key: "variantLabel", header: "Variant", kind: "text", width: 16 },
    { key: "sku", header: "SKU", kind: "text", width: 16 },
    { key: "quantity", header: "Quantity", kind: "int" },
    { key: "priceAtPurchase", header: "Unit price", kind: "money" },
    { key: "lineTotal", header: "Line total", kind: "money", get: (l) => (cents(l.priceAtPurchase) * l.quantity) / 100 },
    { key: "supplyPriceAtPurchase", header: "Unit cost", kind: "money" },
    { key: "lineProfit", header: "Line profit", kind: "money", get: (l) => ((cents(l.priceAtPurchase) - cents(l.supplyPriceAtPurchase)) * l.quantity) / 100 },
];

// ── Queries ──────────────────────────────────────────────────────────────────────────────────────

export async function countOrders(filter: OrdersFilter): Promise<number> {
    const [row] = await sequelize.query<{ total: string | number }>(
        `SELECT COUNT(DISTINCT o.id) AS total FROM Orders o JOIN Users u ON u.id = o.userId WHERE ${filter.where}`,
        { replacements: filter.replacements, type: QueryTypes.SELECT },
    );
    return Number(row?.total ?? 0);
}

// The ids of the matching orders in list order. Taken once, up front, so orders placed while the file
// is being written cannot shift the batches (no duplicates, no gaps).
export async function matchingOrderIds(filter: OrdersFilter): Promise<number[]> {
    const rows = await sequelize.query<{ id: number }>(
        `SELECT o.id FROM Orders o JOIN Users u ON u.id = o.userId WHERE ${filter.where} ORDER BY ${filter.orderBy}`,
        { replacements: filter.replacements, type: QueryTypes.SELECT },
    );
    return rows.map((r) => r.id);
}

const loadOrders = (ids: number[]) =>
    sequelize.query<OrderRow>(
        `SELECT o.id, o.createdAt, u.email, o.status, o.totalAmount, o.discountAmount, dc.code AS discountCode,
                o.shippingCountry, o.shippingCity, o.shippingAddress,
                (SELECT COALESCE(SUM(op.quantity), 0) FROM OrderProducts op WHERE op.orderId = o.id) AS items
           FROM Orders o
           JOIN Users u ON u.id = o.userId
           LEFT JOIN DiscountCodes dc ON dc.id = o.discountCodeId
          WHERE o.id IN (:ids)`,
        { replacements: { ids }, type: QueryTypes.SELECT },
    );

const loadLines = (ids: number[]) =>
    sequelize.query<LineRow>(
        `SELECT op.orderId, o.createdAt, o.status, op.productName, op.variantLabel, op.sku, op.quantity,
                op.priceAtPurchase, op.supplyPriceAtPurchase
           FROM OrderProducts op
           JOIN Orders o ON o.id = op.orderId
          WHERE op.orderId IN (:ids)
          ORDER BY op.id`,
        { replacements: { ids }, type: QueryTypes.SELECT },
    );

// Rows of a chunk, put back in the order of `ids` (IN (...) returns them in any order).
function inIdOrder<T>(ids: number[], rows: T[], idOf: (row: T) => number): T[] {
    const position = new Map(ids.map((id, i) => [id, i]));
    return [...rows].sort((a, b) => (position.get(idOf(a)) ?? 0) - (position.get(idOf(b)) ?? 0)); // stable: lines keep op.id order
}

// ── Workbook ─────────────────────────────────────────────────────────────────────────────────────

// Writes both sheets for the given order ids, in that order. A streamed workbook writes one sheet
// after the other, so the orders are read twice (once per sheet), in chunks.
export async function writeOrdersWorkbook(workbook: ExcelJS.Workbook | ExcelJS.stream.xlsx.WorkbookWriter, ids: number[]): Promise<void> {
    const chunks: number[][] = [];
    for (let i = 0; i < ids.length; i += CHUNK) chunks.push(ids.slice(i, i + CHUNK));

    const orders = addSheet(workbook, "Orders", ORDER_COLUMNS);
    for (const chunk of chunks) for (const row of inIdOrder(chunk, await loadOrders(chunk), (o) => o.id)) orders.add(row);
    orders.done();

    const lines = addSheet(workbook, "Order lines", LINE_COLUMNS);
    for (const chunk of chunks) for (const row of inIdOrder(chunk, await loadLines(chunk), (l) => l.orderId)) lines.add(row);
    lines.done();
}

// "orders_2026-01-01_2026-12-31.xlsx" for a date range, else "orders_<today>.xlsx"
export function ordersFilename(query: { dateFrom?: unknown; dateTo?: unknown }, today = new Date()): string {
    const from = typeof query.dateFrom === "string" ? query.dateFrom : null;
    const to = typeof query.dateTo === "string" ? query.dateTo : null;
    if (from || to) return `orders_${from ?? "start"}_${to ?? today.toISOString().slice(0, 10)}.xlsx`;
    return `orders_${today.toISOString().slice(0, 10)}.xlsx`;
}
