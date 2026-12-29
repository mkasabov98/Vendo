import ExcelJS from "exceljs";
import { QueryTypes } from "sequelize";
import sequelize from "../../config/database";
import { ColumnDef } from "../../lib/excel/columns";
import { randomUUID } from "crypto";
import { addCellRule, addMetaSheet, addSheet, addTemplateHelp, createBander, highlightRowsWhen, protectExceptEditable, TEMPLATE_ROWS } from "../../lib/excel/write";
import { loadSheetRows } from "../admin/productsExport";
import { SheetVariantRow } from "./productSheet";

// The stock sheet (EXCEL-TEMPLATES-PLAN.md, Phase 5): one row per variant; the admin fills in "Add / remove"
// (deliveries: +20) or "Set stock to" (a count: 80), one per row, and uploads the file again
// (services/catalog/stockImport.ts). Every other column is locked.

// In the hidden Meta sheet; the import refuses other Vendo files. v1 (one "New stock" column) is still accepted.
export const STOCK_FILE_KIND = "vendo.stock.v2";
export const STOCK_FILE_KINDS = ["vendo.stock.v1", STOCK_FILE_KIND];
export const MAX_STOCK = 4_294_967_295; // INTEGER UNSIGNED
export const STOCK_SHEET = "Stock";
export const MAX_STOCK_ROWS = 10_000; // per file, both ways: a bigger export could not be imported again

const variantName = (r: SheetVariantRow) => (r.options.length ? r.options.map((o) => o.value).join(" / ") : "(no options)");

export const STOCK_COLUMNS: ColumnDef<SheetVariantRow>[] = [
    { key: "variantId", header: "Variant ID", kind: "int", width: 11, note: "Used to find the variant. Do not change it." },
    { key: "productId", header: "Product ID", kind: "int", width: 11 },
    { key: "name", header: "Product", kind: "text", width: 34 },
    { key: "category", header: "Category", kind: "text", width: 18 },
    { key: "variant", header: "Variant", kind: "text", width: 18, get: variantName },
    { key: "sku", header: "SKU", kind: "text", width: 16, note: "Rows without a Variant ID are matched by SKU." },
    { key: "productActive", header: "Product active", kind: "bool", width: 10 },
    { key: "variantActive", header: "Variant active", kind: "bool", width: 10 },
    {
        key: "stockAtExport",
        header: "Stock at export",
        kind: "int",
        width: 11,
        get: (r) => r.stock,
        note: "The stock when this file was made. If it changed since (orders came in), the import asks before overwriting it.",
    },
    {
        key: "add",
        header: "Add / remove",
        kind: "int",
        width: 12,
        get: () => null,
        editable: true,
        note: "For deliveries and removals: +20 adds 20 to the stock, -2 removes 2. Added to the stock at the moment of the import. Fill in this OR Set stock to, not both.",
    },
    {
        key: "setTo",
        header: "Set stock to",
        kind: "int",
        width: 12,
        get: () => null,
        editable: true,
        note: "For a stock count: the stock becomes this number. Fill in this OR Add / remove, not both.",
    },
];

const INSTRUCTIONS = [
    "How to update stock with this file",
    "",
    "1. In the Stock sheet, fill in ONE of the two columns for each variant whose stock changes:",
    "     Add / remove   for deliveries and removals: +20 adds 20 to the stock, -2 removes 2.",
    "     Set stock to    for a stock count: the stock becomes exactly this number.",
    "   Leave both blank for no change. A row with both filled in is shown in red and cannot be imported.",
    "2. Only these two columns can be edited; the other columns are locked so they cannot be changed by mistake.",
    "3. Save the file as .xlsx and upload it in Vendo: Products > Stock > Upload stock sheet.",
    "4. Press 'Check file' first: it lists every change (e.g. 60 -> 80 (+20)) and any problems, and changes nothing.",
    "5. Press 'Import' to save. All rows are saved together, or none if there is a problem.",
    "",
    "Add / remove is added to the stock at the moment of the import, so orders that came in after this file was",
    "made are kept. Because of that, a sheet with Add / remove values can be imported only once.",
    "",
    "Set stock to replaces the stock. If the stock changed after this file was made (orders came in), the check",
    "shows it so sales are not overwritten by accident; tick 'Overwrite even if the stock changed since the export'",
    "to set it anyway.",
    "",
    "A product whose stock becomes 0 is made inactive (as when it sells out). Products that get stock again are",
    "not made active automatically: the check lists them so you can activate them.",
];

// Non-archived variants of the given products (check against MAX_STOCK_ROWS before loading them)
export async function countStockRows(productIds: number[]): Promise<number> {
    if (productIds.length === 0) return 0;
    const [row] = await sequelize.query<{ n: string | number }>(`SELECT COUNT(*) AS n FROM ProductVariants WHERE productId IN (:ids) AND archivedAt IS NULL`, {
        replacements: { ids: productIds },
        type: QueryTypes.SELECT,
    });
    return Number(row?.n ?? 0);
}

// The rows for the given products (in that order), as in the catalog export.
export async function loadStockRows(productIds: number[]): Promise<SheetVariantRow[]> {
    const rows: SheetVariantRow[] = [];
    for (let i = 0; i < productIds.length; i += 200) rows.push(...(await loadSheetRows(productIds.slice(i, i + 200))));
    return rows;
}

export async function buildStockWorkbook(rows: SheetVariantRow[], exportedAt = new Date()): Promise<ExcelJS.Workbook> {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = "Vendo";
    workbook.created = exportedAt;

    const sheet = addSheet(workbook, STOCK_SHEET, STOCK_COLUMNS);
    const band = createBander<number>(); // every other product shaded, as in the catalog export
    rows.forEach((r) => sheet.add(r, band(r.productId, STOCK_COLUMNS.length)));
    // The two columns to fill in stand out
    const addCol = STOCK_COLUMNS.findIndex((c) => c.key === "add") + 1;
    const setCol = STOCK_COLUMNS.findIndex((c) => c.key === "setTo") + 1;
    for (const col of [addCol, setCol]) sheet.sheet.getCell(1, col).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFF4CC" } };
    addTemplateHelp(sheet.sheet, STOCK_COLUMNS as ColumnDef<never>[], { rows: rows.length });

    // Either column, not both: Excel refuses the second value while typing, and a row where both are filled
    // (e.g. pasted) turns red. The import checks the same rule.
    const lastRow = Math.max(rows.length, TEMPLATE_ROWS) + 1;
    const add = sheet.sheet.getColumn(addCol).letter;
    const set = sheet.sheet.getColumn(setCol).letter;
    const both = "Fill in either Add / remove or Set stock to, not both.";
    addCellRule(sheet.sheet, addCol, lastRow, `AND(INT(${add}2)=${add}2,ABS(${add}2)<=${MAX_STOCK},COUNTA(${set}2)=0)`, `A whole number (+20 adds, -2 removes). ${both}`);
    addCellRule(sheet.sheet, setCol, lastRow, `AND(INT(${set}2)=${set}2,${set}2>=0,${set}2<=${MAX_STOCK},COUNTA(${add}2)=0)`, `A whole number of 0 or more. ${both}`);
    const lastLetter = sheet.sheet.getColumn(STOCK_COLUMNS.length).letter;
    highlightRowsWhen(sheet.sheet, `A2:${lastLetter}${lastRow}`, `AND($${add}2<>"",$${set}2<>"")`);

    await protectExceptEditable(sheet.sheet, STOCK_COLUMNS as ColumnDef<never>[]);

    const help = workbook.addWorksheet("Instructions");
    help.getColumn(1).width = 110;
    INSTRUCTIONS.forEach((line, i) => (help.getCell(i + 1, 1).value = line));
    help.getCell(1, 1).font = { bold: true, size: 13 };

    // sheetId: a sheet with Add / remove values can be imported only once (StockSheetImports)
    addMetaSheet(workbook, STOCK_FILE_KIND, { exportedAt: exportedAt.toISOString(), sheetId: randomUUID() });
    return workbook;
}
