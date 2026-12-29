import ExcelJS from "exceljs";
import { Order, QueryTypes, WhereOptions } from "sequelize";
import sequelize from "../../config/database";
import { ProductCategory } from "../../models/category.model";
import { Product } from "../../models/product.model";
import { ColumnDef } from "../../lib/excel/columns";
import { addSheet, createBander } from "../../lib/excel/write";
import { CATALOG_EXPORT_COLUMNS, SheetVariantRow } from "../catalog/productSheet";
import { ProductsFilterQuery } from "./productsQuery";

// The catalog export of the admin products list (EXCEL-TEMPLATES-PLAN.md, Phase 4).
//   "Products": one row per variant (archived variants left out), in the layout of services/catalog/productSheet.ts;
//               every other product's rows are shaded light blue, so the variants of a product read as a group
//   "Summary":  the filters used, counts and stock value
// Products and their variants are read in batches: a few queries per 200 products, not per product.

const CHUNK = 200;

// The ids of the matching products in list order, taken once up front.
export async function matchingProductIds(where: WhereOptions, order: Order): Promise<number[]> {
    const rows = await Product.findAll({ where, order, attributes: ["id"], raw: true });
    return rows.map((r) => r.id);
}

interface VariantSqlRow {
    id: number;
    productId: number;
    sku: string | null;
    supplyPrice: string | null;
    margin: string | null;
    finalPrice: string;
    stock: number;
    imageUrl: string | null;
    isActive: number | boolean;
}

interface ValueSqlRow {
    variantId: number;
    name: string;
    value: string;
}

const num = (value: string | number | null | undefined) => (value === null || value === undefined ? null : Number(value));

// The rows of a batch of products, in the order of `ids`, each product's variants in their own order.
export async function loadSheetRows(ids: number[]): Promise<SheetVariantRow[]> {
    if (ids.length === 0) return [];
    const products = await Product.findAll({
        where: { id: ids },
        attributes: ["id", "name", "description", "supplyPrice", "margin", "imageUrl", "isActive", "starReview", "reviewsCount", "createdAt", "updatedAt"],
        include: [{ model: ProductCategory, as: "ProductCategory", attributes: ["categoryName"] }],
    });
    const variants = await sequelize.query<VariantSqlRow>(
        `SELECT v.id, v.productId, v.sku, v.supplyPrice, v.margin, v.finalPrice, v.stock, v.imageUrl, v.isActive
           FROM ProductVariants v
          WHERE v.productId IN (:ids) AND v.archivedAt IS NULL
          ORDER BY v.productId, v.position, v.id`,
        { replacements: { ids }, type: QueryTypes.SELECT },
    );
    const values = variants.length
        ? await sequelize.query<ValueSqlRow>(
              `SELECT vv.variantId, o.name, ov.value
                 FROM ProductVariantValues vv
                 JOIN ProductOptionValues ov ON ov.id = vv.optionValueId
                 JOIN ProductOptions o ON o.id = ov.optionId
                WHERE vv.variantId IN (:variantIds)
                ORDER BY vv.variantId, o.position, o.id`,
              { replacements: { variantIds: variants.map((v) => v.id) }, type: QueryTypes.SELECT },
          )
        : [];

    const valuesOf = new Map<number, { name: string; value: string }[]>();
    for (const v of values) {
        if (!valuesOf.has(v.variantId)) valuesOf.set(v.variantId, []);
        valuesOf.get(v.variantId)!.push({ name: v.name, value: v.value });
    }
    const variantsOf = new Map<number, VariantSqlRow[]>();
    for (const v of variants) {
        if (!variantsOf.has(v.productId)) variantsOf.set(v.productId, []);
        variantsOf.get(v.productId)!.push(v);
    }
    const productById = new Map(products.map((p) => [p.id, p]));

    const rows: SheetVariantRow[] = [];
    for (const id of ids) {
        const p = productById.get(id);
        if (!p) continue; // deleted during the export
        const category = (p as Product & { ProductCategory?: ProductCategory }).ProductCategory?.categoryName ?? "";
        for (const v of variantsOf.get(id) ?? []) {
            rows.push({
                productId: p.id,
                variantId: v.id,
                name: p.name,
                description: p.description,
                category,
                supplyPrice: Number(p.supplyPrice),
                margin: Number(p.margin),
                imageUrl: p.imageUrl ?? null,
                productActive: !!p.isActive,
                options: valuesOf.get(v.id) ?? [],
                sku: v.sku,
                stock: Number(v.stock),
                variantSupplyPrice: num(v.supplyPrice),
                variantMargin: num(v.margin),
                variantImageUrl: v.imageUrl,
                variantActive: !!Number(v.isActive),
                finalPrice: Number(v.finalPrice),
                rating: num(p.starReview),
                reviews: Number(p.reviewsCount ?? 0),
                createdAt: p.createdAt,
                updatedAt: p.updatedAt,
            });
        }
    }
    return rows;
}

// ── Summary ──────────────────────────────────────────────────────────────────────────────────────

export interface CatalogTotals {
    products: number;
    variants: number;
    units: number;
    valueAtCost: number; // stock x supply price (the variant's, else the product's)
    valueAtPrice: number; // stock x final price
}

export function addToTotals(totals: CatalogTotals, rows: SheetVariantRow[], cents: { cost: number; price: number }) {
    for (const r of rows) {
        totals.variants++;
        totals.units += r.stock;
        cents.cost += r.stock * Math.round((r.variantSupplyPrice ?? r.supplyPrice) * 100);
        cents.price += r.stock * Math.round(r.finalPrice * 100);
    }
    totals.valueAtCost = cents.cost / 100;
    totals.valueAtPrice = cents.price / 100;
}

const STATUS_LABELS: Record<string, string> = { all: "All", active: "Active", inactive: "Inactive" };
const STOCK_LABELS: Record<string, string> = {
    all: "All",
    instock: "In stock (10+)",
    lowstock: "Low stock (1-9)",
    outofstock: "Out of stock",
    lowvariants: "Variants running low",
    soldoutvariants: "Some variants sold out",
};
const SORT_LABELS: Record<string, string> = {
    id: "ID",
    name: "Name",
    finalPrice: "Price",
    supplyPrice: "Supply price",
    margin: "Margin",
    stock: "Stock",
    reviews: "Reviews",
    rating: "Rating",
    createdAt: "Created",
    updatedAt: "Updated",
};
const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const label = (labels: Record<string, string>, value: unknown, fallback: string) => (Object.prototype.hasOwnProperty.call(labels, text(value)) ? labels[text(value)] : fallback);

interface SummaryRow {
    item: string;
    value: string | number | Date | null;
    format?: string;
}
const SUMMARY_COLUMNS: ColumnDef<SummaryRow>[] = [
    { key: "item", header: "Item", kind: "text", width: 24 },
    { key: "value", header: "Value", kind: "any", width: 40 },
];

export function summaryRows(query: ProductsFilterQuery, categoryNames: string[], totals: CatalogTotals, generatedAt: Date): SummaryRow[] {
    return [
        { item: "Report", value: "Vendo product catalog" },
        { item: "Generated (UTC)", value: generatedAt, format: "yyyy-mm-dd hh:mm" },
        { item: "Search", value: text(query.searchString) || "(none)" },
        { item: "Categories", value: categoryNames.length ? categoryNames.join(", ") : "All" },
        { item: "Status", value: label(STATUS_LABELS, query.status, "All") },
        { item: "Stock filter", value: label(STOCK_LABELS, query.stockFilter, "All") },
        { item: "Sorted by", value: `${label(SORT_LABELS, query.sortBy, "Created")} (${query.sortDir === "asc" ? "ascending" : "descending"})` },
        { item: "Products", value: totals.products, format: "0" },
        { item: "Variants (rows)", value: totals.variants, format: "0" },
        { item: "Units in stock", value: totals.units, format: "#,##0" },
        { item: "Stock value at cost", value: totals.valueAtCost, format: "#,##0.00" },
        { item: "Stock value at price", value: totals.valueAtPrice, format: "#,##0.00" },
        { item: "Note", value: "One row per variant. Blank variant supply price / margin / image = the product's. Archived variants are not included." },
    ];
}

// ── Workbook ─────────────────────────────────────────────────────────────────────────────────────

export async function writeCatalogWorkbook(
    workbook: ExcelJS.stream.xlsx.WorkbookWriter | ExcelJS.Workbook,
    ids: number[],
    summary: { query: ProductsFilterQuery; categoryNames: string[]; generatedAt?: Date },
): Promise<CatalogTotals> {
    const totals: CatalogTotals = { products: 0, variants: 0, units: 0, valueAtCost: 0, valueAtPrice: 0 };
    const cents = { cost: 0, price: 0 };
    const products = new Set<number>();

    const sheet = addSheet(workbook, "Products", CATALOG_EXPORT_COLUMNS);
    const band = createBander<number>(); // every other product shaded, so its variants read as one group
    for (let i = 0; i < ids.length; i += CHUNK) {
        const rows = await loadSheetRows(ids.slice(i, i + CHUNK));
        rows.forEach((r) => {
            sheet.add(r, band(r.productId, CATALOG_EXPORT_COLUMNS.length));
            products.add(r.productId);
        });
        addToTotals(totals, rows, cents);
    }
    sheet.done();
    totals.products = products.size;

    // Streamed workbooks are written sheet by sheet: the summary comes second, when the totals are known.
    const sheet2 = addSheet(workbook, "Summary", SUMMARY_COLUMNS);
    for (const r of summaryRows(summary.query, summary.categoryNames, totals, summary.generatedAt ?? new Date())) {
        sheet2.add(r, (row) => {
            if (r.format) row.getCell(2).numFmt = r.format;
            row.getCell(2).alignment = { horizontal: "left", wrapText: true };
        });
    }
    sheet2.done();
    return totals;
}
