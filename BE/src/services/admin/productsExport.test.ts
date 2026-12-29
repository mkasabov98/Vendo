import ExcelJS from "exceljs";
import { afterEach, describe, expect, it, vi } from "vitest";
import sequelize from "../../config/database";
import { Product } from "../../models/product.model";
import { CATALOG_EXPORT_COLUMNS, PRODUCT_SHEET_COLUMNS } from "../catalog/productSheet";
import { loadSheetRows, summaryRows, writeCatalogWorkbook } from "./productsExport";
import { BAND_FILL } from "../../lib/excel/write";

afterEach(() => vi.restoreAllMocks());

const created = new Date("2025-05-01T10:00:00Z");
const product = (id: number, extra: object = {}) => ({
    id,
    name: `Product ${id}`,
    description: "Nice",
    supplyPrice: "10.00",
    margin: "50.00",
    imageUrl: `https://img/${id}.jpg`,
    isActive: true,
    starReview: "4.5",
    reviewsCount: 2,
    createdAt: created,
    updatedAt: created,
    ProductCategory: { categoryName: "Clothing" },
    ...extra,
});

// Product 1: a T-shirt with Color x Size (2 variants, one with its own supply price); product 2: no options.
function stubCatalog() {
    vi.spyOn(Product, "findAll").mockResolvedValue([product(2, { ProductCategory: { categoryName: "Home" } }), product(1)] as never);
    return vi.spyOn(sequelize, "query").mockImplementation((async (sql: string) => {
        if (sql.includes("FROM ProductVariants v"))
            return [
                { id: 11, productId: 1, sku: "TEE-R-M", supplyPrice: null, margin: null, finalPrice: "15.00", stock: 4, imageUrl: null, isActive: 1 },
                { id: 12, productId: 1, sku: "TEE-R-L", supplyPrice: "12.00", margin: "25.00", finalPrice: "15.00", stock: 0, imageUrl: "https://img/l.jpg", isActive: 0 },
                { id: 21, productId: 2, sku: null, supplyPrice: null, margin: null, finalPrice: "15.00", stock: 7, imageUrl: null, isActive: 1 },
            ];
        if (sql.includes("FROM ProductVariantValues"))
            return [
                { variantId: 11, name: "Color", value: "Red" },
                { variantId: 11, name: "Size", value: "M" },
                { variantId: 12, name: "Color", value: "Red" },
                { variantId: 12, name: "Size", value: "L" },
            ];
        return [];
    }) as never);
}

describe("column layout", () => {
    it("the export = IDs + the sheet columns (the Phase 7 template) + read-only info", () => {
        const headers = CATALOG_EXPORT_COLUMNS.map((c) => c.header);
        expect(headers.slice(0, 2)).toEqual(["Product ID", "Variant ID"]);
        expect(headers.slice(2, 2 + PRODUCT_SHEET_COLUMNS.length)).toEqual(PRODUCT_SHEET_COLUMNS.map((c) => c.header));
        expect(PRODUCT_SHEET_COLUMNS.map((c) => c.header)).toEqual([
            "Product key", "Name", "Description", "Category", "Supply price", "Margin %", "Image URL", "Active",
            "Option 1", "Value 1", "Option 2", "Value 2", "Option 3", "Value 3",
            "SKU", "Stock", "Variant supply price", "Variant margin %", "Variant image URL", "Variant active",
        ]);
        expect(headers.slice(-5)).toEqual(["Final price", "Rating", "Reviews", "Created (UTC)", "Updated (UTC)"]);
        expect(new Set(CATALOG_EXPORT_COLUMNS.map((c) => c.key)).size).toBe(CATALOG_EXPORT_COLUMNS.length);
    });
});

describe("loadSheetRows", () => {
    it("one row per variant, products in the order asked, options in option order, overrides blank when not set", async () => {
        stubCatalog();
        const rows = await loadSheetRows([1, 2, 99]); // 99: deleted meanwhile
        expect(rows.map((r) => [r.productId, r.variantId])).toEqual([
            [1, 11],
            [1, 12],
            [2, 21],
        ]);
        expect(rows[0]).toMatchObject({ category: "Clothing", supplyPrice: 10, margin: 50, options: [{ name: "Color", value: "Red" }, { name: "Size", value: "M" }], variantSupplyPrice: null, variantActive: true, rating: 4.5 });
        expect(rows[1]).toMatchObject({ variantSupplyPrice: 12, variantMargin: 25, variantImageUrl: "https://img/l.jpg", variantActive: false });
        expect(rows[2]).toMatchObject({ category: "Home", options: [], sku: null, stock: 7 });
    });

    it("does not query for nothing", async () => {
        const query = vi.spyOn(sequelize, "query");
        expect(await loadSheetRows([])).toEqual([]);
        expect(query).not.toHaveBeenCalled();
    });
});

describe("writeCatalogWorkbook", () => {
    it("writes the Products sheet and a Summary with the filters and totals", async () => {
        stubCatalog();
        const wb = new ExcelJS.Workbook();
        const totals = await writeCatalogWorkbook(wb, [1, 2], { query: { searchString: "tee", status: "active", stockFilter: "soldoutvariants", sortBy: "name", sortDir: "asc" }, categoryNames: ["Clothing"] });
        // units 4 + 0 + 7; cost 4 x 10 + 0 x 12 + 7 x 10; price (4 + 7) x 15
        expect(totals).toEqual({ products: 2, variants: 3, units: 11, valueAtCost: 110, valueAtPrice: 165 });
        expect(wb.worksheets.map((w) => w.name)).toEqual(["Products", "Summary"]);

        const row = (n: number) => (wb.getWorksheet("Products")!.getRow(n).values as unknown[]).slice(1);
        expect(row(2).slice(0, 20)).toEqual([1, 11, "1", "Product 1", "Nice", "Clothing", 10, 50, "https://img/1.jpg", "Yes", "Color", "Red", "Size", "M", undefined, undefined, "TEE-R-M", 4, undefined, undefined]);
        expect(row(4).slice(10, 14)).toEqual([undefined, undefined, undefined, undefined]); // no options

        const summary = Object.fromEntries(wb.getWorksheet("Summary")!.getSheetValues().slice(2).map((r) => [(r as unknown[])[1], (r as unknown[])[2]]));
        expect(summary).toMatchObject({
            Search: "tee",
            Categories: "Clothing",
            Status: "Active",
            "Stock filter": "Some variants sold out",
            "Sorted by": "Name (ascending)",
            Products: 2,
            "Variants (rows)": 3,
            "Stock value at cost": 110,
        });
    });

    it("shades every other product, across the whole row, without touching the values or the number formats", async () => {
        stubCatalog();
        const wb = new ExcelJS.Workbook();
        await writeCatalogWorkbook(wb, [1, 2], { query: {}, categoryNames: [] });
        const ws = wb.getWorksheet("Products")!;
        const columns = CATALOG_EXPORT_COLUMNS.length;
        const shadedCells = (row: number) => Array.from({ length: columns }, (_, i) => ws.getCell(row, i + 1)).filter((c) => (c.fill as ExcelJS.FillPattern | undefined)?.fgColor?.argb === BAND_FILL.fgColor?.argb).length;
        expect(shadedCells(2)).toBe(0); // product 1, first variant: white
        expect(shadedCells(3)).toBe(0); // product 1, second variant: white
        expect(shadedCells(4)).toBe(columns); // product 2: grey, also the empty option cells
        expect(ws.getCell("A1").fill).toMatchObject({ fgColor: { argb: "FFEFF1F5" } }); // the header keeps its own colour
        expect(ws.getCell(4, 7).numFmt).toBe("#,##0.00"); // Supply price still formatted as money
        expect(ws.getCell(4, 7).value).toBe(10);
    });

    it("summaryRows: unknown filter values read as 'All', never echoed raw", () => {
        const rows = summaryRows({ status: "weird", stockFilter: "constructor" }, [], { products: 0, variants: 0, units: 0, valueAtCost: 0, valueAtPrice: 0 }, created);
        const find = (item: string) => rows.find((r) => r.item === item)?.value;
        expect(find("Status")).toBe("All");
        expect(find("Stock filter")).toBe("All");
        expect(find("Search")).toBe("(none)");
    });
});
