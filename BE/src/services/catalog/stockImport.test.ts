import ExcelJS from "exceljs";
import { UniqueConstraintError } from "sequelize";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
    Object.assign(process.env, { DB_HOST: "127.0.0.1", DB_PORT: "1", DB_NAME: "test", DB_USER: "test", DB_PASSWORD: "test" });
});
vi.mock("./aggregates", () => ({
    recomputeProductAggregates: vi.fn(async () => undefined),
    deactivateSoldOut: vi.fn(async () => []),
}));

import sequelize from "../../config/database";
import { SheetRow } from "../../lib/excel/read";
import { addMetaSheet } from "../../lib/excel/write";
import { StockSheetImport } from "../../models/stockSheetImport.model";
import { deactivateSoldOut, recomputeProductAggregates } from "./aggregates";
import { SheetVariantRow } from "./productSheet";
import { BOTH_FILLED, importStockFile, KnownVariant, planStock } from "./stockImport";
import { buildStockWorkbook, STOCK_COLUMNS } from "./stockSheet";

// ── planStock (no database) ──────────────────────────────────────────────────────────────────────

const known = (v: Partial<KnownVariant> & { id: number }): KnownVariant => ({ productId: 1, productName: "Tee", label: null, sku: null, stock: 10, archived: false, ...v });
const variants = (...list: KnownVariant[]) => ({
    byId: new Map(list.map((v) => [v.id, v])),
    bySku: new Map(list.filter((v) => v.sku).map((v) => [v.sku!.toLowerCase(), v])),
});
const row = (rowNumber: number, values: SheetRow["values"]): SheetRow => ({ rowNumber, values });

describe("planStock", () => {
    const catalog = variants(known({ id: 11, sku: "TEE-M", stock: 10 }), known({ id: 12, sku: "TEE-L", stock: 0 }), known({ id: 13, stock: 5, archived: true, productName: "Old mug" }));

    it("Add / remove adds to the current stock; Set stock to replaces it; blank = no change", () => {
        const plan = planStock([row(2, { variantId: 11, stockAtExport: 10, add: 20 }), row(3, { variantId: 12, stockAtExport: 0, setTo: 7 }), row(5, { variantId: 11 })], "Stock", catalog, false);
        expect(plan.problems).toEqual([]);
        expect(plan.changes).toEqual([
            { row: 2, variantId: 11, productId: 1, mode: "add", amount: 20, from: 10, to: 30, stockAtExport: 10 },
            { row: 3, variantId: 12, productId: 1, mode: "set", amount: 7, from: 0, to: 7, stockAtExport: 0 },
        ]);
        expect(plan.blank).toBe(1);
    });

    it("removing with a minus; +0 and setting the same stock are unchanged", () => {
        const plan = planStock([row(2, { variantId: 11, add: -4 }), row(3, { variantId: 12, add: 0 })], "Stock", catalog, false);
        expect(plan.changes.map((c) => [c.mode, c.from, c.to])).toEqual([["add", 10, 6]]);
        expect(plan.unchanged).toBe(1);
        expect(planStock([row(4, { variantId: 11, setTo: 10 })], "Stock", catalog, false).unchanged).toBe(1);
    });

    it("both columns filled in one row is an error, nothing is taken from that row", () => {
        const plan = planStock([row(6, { variantId: 11, add: 5, setTo: 50 })], "Stock", catalog, false);
        expect(plan.problems).toEqual([{ sheet: "Stock", row: 6, column: "Add / remove", message: BOTH_FILLED }]);
        expect(plan.changes).toEqual([]);
    });

    it("finds a variant by SKU (case-insensitive) when there is no Variant ID", () => {
        const plan = planStock([row(2, { sku: "tee-l", add: 4 })], "Stock", catalog, false);
        expect(plan.changes.map((c) => [c.variantId, c.to])).toEqual([[12, 4]]);
    });

    it.each([
        [{ variantId: 99, add: 1 }, "Variant ID", "No variant with this ID"],
        [{ sku: "NOPE", setTo: 1 }, "SKU", "No variant with this SKU"],
        [{ add: 1 }, "Variant ID", "A Variant ID or a SKU is needed to find the variant"],
        [{ variantId: 11, sku: "TEE-L", add: 1 }, "SKU", 'does not match variant 11, whose SKU is "TEE-M"'],
        [{ variantId: 13, add: 1 }, "Variant ID", 'This variant was removed from "Old mug"'],
        [{ variantId: 11, setTo: -1 }, "Set stock to", "must be 0 or more (to remove stock, use Add / remove with a minus, e.g. -2)"],
        [{ variantId: 11, add: -11 }, "Add / remove", "would make the stock -1: it is 10"],
        [{ variantId: 11, setTo: 5_000_000_000 }, "Set stock to", "is too large"],
        [{ variantId: 11, add: -5_000_000_000 }, "Add / remove", "is too large"],
    ])("%j -> %s: %s", (values, column, message) => {
        const plan = planStock([row(7, values as SheetRow["values"])], "Stock", catalog, false);
        expect(plan.problems).toEqual([{ sheet: "Stock", row: 7, column, message }]);
        expect(plan.changes).toEqual([]);
    });

    it("the same variant twice is a problem on the second row", () => {
        const plan = planStock([row(2, { variantId: 11, add: 1 }), row(5, { sku: "TEE-M", setTo: 2 })], "Stock", catalog, false);
        expect(plan.problems).toEqual([{ sheet: "Stock", row: 5, column: "Variant ID", message: "The same variant is also on row 2" }]);
    });

    it("Set stock to on a stock that changed since the export: an error, or with force a warning", () => {
        const rows = [row(2, { variantId: 11, stockAtExport: 13, setTo: 50 })];
        const refused = planStock(rows, "Stock", catalog, false);
        expect(refused.problems[0]).toMatchObject({ row: 2, column: "Stock at export", message: expect.stringMatching(/^Stock changed since the export: it is 10 now.*Overwrite.*Add \/ remove/) });
        expect(refused.problems[0].severity).toBeUndefined();
        expect(refused.changes).toEqual([]);

        const forced = planStock(rows, "Stock", catalog, true);
        expect(forced.problems).toEqual([{ sheet: "Stock", row: 2, column: "Stock at export", message: "Stock changed since the export (it is 10 now); it will be set to 50", severity: "warning" }]);
        expect(forced.changes.map((c) => c.to)).toEqual([50]);
        expect(forced.overwritten).toBe(1);
    });

    it("Add / remove on a stock that changed since the export: fine (added to the stock of now), with a note", () => {
        const plan = planStock([row(2, { variantId: 11, stockAtExport: 13, add: 20 })], "Stock", catalog, false);
        expect(plan.changes.map((c) => [c.from, c.to])).toEqual([[10, 30]]);
        expect(plan.problems).toEqual([{ sheet: "Stock", row: 2, column: "Stock at export", message: "Stock changed since the export (it is 10 now): 20 will be added to 10", severity: "warning" }]);
    });
});

// ── The whole import (database stubbed) ──────────────────────────────────────────────────────────

const sheetRow = (variantId: number, productId: number, stock: number, sku: string | null, options: { name: string; value: string }[] = []): SheetVariantRow => ({
    productId,
    variantId,
    name: `Product ${productId}`,
    description: "",
    category: "Clothing",
    supplyPrice: 10,
    margin: 50,
    imageUrl: null,
    productActive: true,
    options,
    sku,
    stock,
    variantSupplyPrice: null,
    variantMargin: null,
    variantImageUrl: null,
    variantActive: true,
    finalPrice: 15,
    rating: null,
    reviews: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
});

const ADD_COL = STOCK_COLUMNS.findIndex((c) => c.key === "add") + 1;
const SET_COL = STOCK_COLUMNS.findIndex((c) => c.key === "setTo") + 1;

// The downloaded stock sheet, filled in as the admin would: { variantId: { add } | { set } }
async function filledSheet(fill: Record<number, { add?: number | string; set?: number | string }>, edit?: (wb: ExcelJS.Workbook) => void): Promise<Buffer> {
    const wb = await buildStockWorkbook([sheetRow(11, 1, 10, "TEE-M", [{ name: "Size", value: "M" }]), sheetRow(12, 1, 2, "TEE-L", [{ name: "Size", value: "L" }]), sheetRow(21, 2, 7, null)]);
    const ws = wb.getWorksheet("Stock")!;
    ws.eachRow((r, n) => {
        const f = fill[r.getCell(1).value as number];
        if (n === 1 || !f) return;
        if (f.add !== undefined) r.getCell(ADD_COL).value = f.add;
        if (f.set !== undefined) r.getCell(SET_COL).value = f.set;
    });
    edit?.(wb);
    return Buffer.from((await wb.xlsx.writeBuffer()) as ArrayBuffer);
}

// The database: the variants as they are now, and every statement run
let dbStock: Record<number, number>;
let statements: string[];
let committed: boolean;
function stubDatabase() {
    statements = [];
    committed = false;
    vi.spyOn(sequelize, "query").mockImplementation((async (sql: string, options: { replacements?: Record<string, unknown> }) => {
        statements.push(sql);
        const ids = (options?.replacements?.ids as number[]) ?? [];
        if (sql.includes("FROM ProductVariants v JOIN Products p"))
            return Object.entries(dbStock).map(([id, stock]) => ({
                id: Number(id),
                productId: Number(id) < 20 ? 1 : 2,
                sku: { 11: "TEE-M", 12: "TEE-L" }[Number(id)] ?? null,
                stock,
                archivedAt: null,
                productName: `Product ${Number(id) < 20 ? 1 : 2}`,
                label: { 11: "M", 12: "L" }[Number(id)] ?? null,
            }));
        if (sql.includes("FOR UPDATE")) return ids.map((id) => ({ id, stock: dbStock[id] }));
        if (sql.includes("FROM CartProducts")) return [{ variants: 1, carts: 3 }];
        if (sql.includes("isActive = 0 AND stock > 0")) return [{ id: 2, name: "Product 2" }];
        return [];
    }) as never);
    // A managed transaction: commit if the callback returns, roll back if it throws
    vi.spyOn(sequelize, "transaction").mockImplementation((async (run: (t: unknown) => Promise<unknown>) => {
        const result = await run({ LOCK: { UPDATE: "UPDATE" } });
        committed = true;
        return result;
    }) as never);
    vi.spyOn(StockSheetImport, "findByPk").mockResolvedValue(null);
    vi.spyOn(StockSheetImport, "create").mockResolvedValue({} as never);
}

beforeEach(() => {
    vi.restoreAllMocks();
    vi.mocked(recomputeProductAggregates).mockClear();
    vi.mocked(deactivateSoldOut).mockReset().mockResolvedValue([{ id: 1, name: "Product 1" }]);
    dbStock = { 11: 10, 12: 2, 21: 7 };
    stubDatabase();
});

const updates = () => statements.filter((s) => s.startsWith("UPDATE ProductVariants"));
// Replaces what the locked SELECT ... FOR UPDATE returns (an order came in after the check)
function lockedStock(rows: { id: number; stock: number }[]) {
    const query = vi.mocked(sequelize.query);
    const original = query.getMockImplementation()!;
    query.mockImplementation((async (sql: string, options: never) => {
        if (sql.includes("FOR UPDATE")) {
            statements.push(sql);
            return rows;
        }
        return original(sql, options);
    }) as never);
    return query;
}

describe("importStockFile", () => {
    it("check (dry run): runs everything in a transaction and rolls it back, with every change listed", async () => {
        const result = await importStockFile(await filledSheet({ 11: { add: 20 }, 12: { set: 0 }, 21: { set: 7 } }), { dryRun: true, force: false });
        expect(result.ok).toBe(true);
        expect(result.summary).toEqual({
            rows: 3,
            changes: 2,
            added: 1,
            set: 1,
            unchanged: 1,
            blank: 0,
            productsAffected: 1,
            overwritten: 0,
            deactivated: [{ id: 1, name: "Product 1" }],
            inactiveWithStock: [{ id: 2, name: "Product 2" }],
            zeroedInCarts: { variants: 1, carts: 3 },
            lines: [
                { row: 2, sku: "TEE-M", product: "Product 1", variant: "M", mode: "add", from: 10, to: 30 },
                { row: 3, sku: "TEE-L", product: "Product 1", variant: "L", mode: "set", from: 2, to: 0 },
            ],
            linesTruncated: false,
        });
        expect(updates()).toHaveLength(1); // written inside the transaction...
        expect(committed).toBe(false); // ...and rolled back
        expect(StockSheetImport.create).not.toHaveBeenCalled(); // a check is not an import
        expect(recomputeProductAggregates).toHaveBeenCalledWith([1], expect.anything());
    });

    it("import: adds to the stock as it is at the moment of the import (an order came in after the check)", async () => {
        const file = await filledSheet({ 11: { add: 20 } });
        const query = lockedStock([{ id: 11, stock: 9 }]); // checked against 10; an order took 1 before the lock
        const result = await importStockFile(file, { dryRun: false, force: false, userId: 2 });
        expect(result.ok).toBe(true);
        expect(committed).toBe(true);
        expect(result.summary.lines).toEqual([expect.objectContaining({ from: 9, to: 29 })]);
        const update = query.mock.calls.find(([sql]) => String(sql).startsWith("UPDATE ProductVariants"))!;
        expect((update[1] as { replacements: object }).replacements).toMatchObject({ id0: 11, to0: 29 });
    });

    it("import with Add / remove records the sheet; importing it again is refused", async () => {
        const file = await filledSheet({ 11: { add: 20 } });
        await importStockFile(file, { dryRun: false, force: false, userId: 2 });
        expect(StockSheetImport.create).toHaveBeenCalledWith({ sheetId: expect.stringMatching(/^[0-9a-f-]{36}$/), importedBy: 2, changes: 1 }, expect.anything());

        vi.mocked(StockSheetImport.findByPk).mockResolvedValue({ createdAt: new Date("2026-12-29T16:39:00Z") } as never);
        const again = await importStockFile(file, { dryRun: true, force: false });
        expect(again.ok).toBe(false);
        expect(again.problems[0]).toEqual({ sheet: "Stock", row: 1, column: null, message: expect.stringMatching(/^This sheet was already imported on 2026-12-29 16:39 \(UTC\)\. .*a second time/) });
    });

    it("a sheet with only Set stock to may be imported again (setting twice changes nothing) and is not recorded", async () => {
        vi.mocked(StockSheetImport.findByPk).mockResolvedValue({ createdAt: new Date() } as never);
        const result = await importStockFile(await filledSheet({ 11: { set: 25 } }), { dryRun: false, force: false });
        expect(result.ok).toBe(true);
        expect(StockSheetImport.findByPk).not.toHaveBeenCalled();
        expect(StockSheetImport.create).not.toHaveBeenCalled();
    });

    it("two admins importing the same sheet at once: the second one is rolled back", async () => {
        vi.mocked(StockSheetImport.create).mockRejectedValue(new UniqueConstraintError({}));
        const result = await importStockFile(await filledSheet({ 11: { add: 20 } }), { dryRun: false, force: false });
        expect(result.ok).toBe(false);
        expect(result.problems[0].message).toMatch(/imported a moment ago/);
        expect(committed).toBe(false);
    });

    it("an order came in after the check and a removal would go below 0: found under the lock, nothing written", async () => {
        const file = await filledSheet({ 12: { add: -2 } });
        lockedStock([{ id: 12, stock: 1 }]);
        const result = await importStockFile(file, { dryRun: false, force: false });
        expect(result.ok).toBe(false);
        expect(result.problems).toEqual([expect.objectContaining({ row: 3, column: "Add / remove", message: "would make the stock -1: it is 1 now (orders came in)" })]);
        expect(updates()).toEqual([]);
        expect(committed).toBe(false);
    });

    it("Set stock to on a stock that changed after the check: found under the lock, nothing written", async () => {
        const file = await filledSheet({ 11: { set: 25 } });
        lockedStock([{ id: 11, stock: 9 }]);
        const result = await importStockFile(file, { dryRun: false, force: false });
        expect(result.problems).toEqual([expect.objectContaining({ row: 2, column: "Stock at export", message: expect.stringMatching(/^Stock changed since the export: it is 9 now/) })]);
        expect(updates()).toEqual([]);
    });

    it("one bad row: nothing is written, every problem reported", async () => {
        const result = await importStockFile(await filledSheet({ 11: { add: 5, set: 50 }, 12: { set: -4 }, 21: { add: "many" } }), { dryRun: false, force: false });
        expect(result.ok).toBe(false);
        expect(result.problems.map((p) => [p.row, p.column, p.message])).toEqual([
            [2, "Add / remove", BOTH_FILLED],
            [3, "Set stock to", "must be 0 or more (to remove stock, use Add / remove with a minus, e.g. -2)"],
            [4, "Add / remove", "must be a number"],
        ]);
        expect(statements.some((s) => s.includes("FOR UPDATE"))).toBe(false);
    });

    it("nothing to change: ok, no transaction", async () => {
        const result = await importStockFile(await filledSheet({}), { dryRun: false, force: false });
        expect(result).toMatchObject({ ok: true, summary: { rows: 3, changes: 0, blank: 3 } });
        expect(sequelize.transaction).not.toHaveBeenCalled();
    });

    it("refuses another Vendo file, and a sheet without either stock column", async () => {
        const other = new ExcelJS.Workbook();
        other.addWorksheet("Products").addRow(["Product key"]);
        addMetaSheet(other, "vendo.products.v1");
        await expect(importStockFile(Buffer.from((await other.xlsx.writeBuffer()) as ArrayBuffer), { dryRun: true, force: false })).rejects.toMatchObject({
            status: 400,
            message: expect.stringMatching(/not a Vendo stock sheet/),
        });

        const noColumns = await filledSheet({}, (wb) => {
            const ws = wb.getWorksheet("Stock")!;
            ws.getCell(1, ADD_COL).value = "Notes";
            ws.getCell(1, SET_COL).value = "More notes";
        });
        const result = await importStockFile(noColumns, { dryRun: true, force: false });
        expect(result.problems).toEqual([{ sheet: "Stock", row: 1, column: null, message: 'The columns "Add / remove" and "Set stock to" are missing: the file needs at least one of them' }]);
    });

    it("a stock sheet downloaded before the change (one 'New stock' column, v1) still sets the stock", async () => {
        const wb = new ExcelJS.Workbook();
        const ws = wb.addWorksheet("Stock");
        ws.addRow(["Variant ID", "SKU", "Stock at export", "New stock"]);
        ws.addRow([11, "TEE-M", 10, 20]);
        addMetaSheet(wb, "vendo.stock.v1");
        const result = await importStockFile(Buffer.from((await wb.xlsx.writeBuffer()) as ArrayBuffer), { dryRun: true, force: false });
        expect(result.ok).toBe(true);
        expect(result.summary.lines).toEqual([expect.objectContaining({ mode: "set", from: 10, to: 20 })]);
    });

    it("a hand-made file (no Meta sheet, other sheet name, SKUs only) works", async () => {
        const wb = new ExcelJS.Workbook();
        const ws = wb.addWorksheet("My stock");
        ws.addRow(["sku", "add / remove"]);
        ws.addRow(["TEE-L", 40]);
        const result = await importStockFile(Buffer.from((await wb.xlsx.writeBuffer()) as ArrayBuffer), { dryRun: true, force: false });
        expect(result.ok).toBe(true);
        expect(result.summary.lines).toEqual([expect.objectContaining({ mode: "add", from: 2, to: 42 })]);
    });
});

describe("buildStockWorkbook", () => {
    it("two editable columns with their rules, the rest locked; both filled turns red; a sheet id; shaded by product", async () => {
        const built = await buildStockWorkbook([sheetRow(11, 1, 10, "TEE-M", [{ name: "Size", value: "M" }]), sheetRow(21, 2, 7, null)]);
        // As the admin gets it: written and read back (exceljs shows validations on cells only after a read)
        const wb = new ExcelJS.Workbook();
        await wb.xlsx.load((await built.xlsx.writeBuffer()) as ExcelJS.Buffer);
        expect(wb.worksheets.map((w) => [w.name, w.state])).toEqual([
            ["Stock", "visible"],
            ["Instructions", "visible"],
            ["Meta", "veryHidden"],
        ]);
        const ws = wb.getWorksheet("Stock")!;
        expect((ws.getRow(1).values as unknown[]).slice(1)).toEqual(["Variant ID", "Product ID", "Product", "Category", "Variant", "SKU", "Product active", "Variant active", "Stock at export", "Add / remove", "Set stock to"]);
        expect((ws.getRow(2).values as unknown[]).slice(1, 10)).toEqual([11, 1, "Product 1", "Clothing", "M", "TEE-M", "Yes", "Yes", 10]);
        expect(ws.getCell(3, 5).value).toBe("(no options)");
        for (const col of [ADD_COL, SET_COL]) {
            expect(ws.getCell(2, col).value).toBeNull();
            expect(ws.getCell(2, col).protection?.locked).toBe(false);
        }
        expect(ws.getCell(2, 1).protection?.locked).not.toBe(false);
        expect(ws.getCell(2, ADD_COL).dataValidation).toMatchObject({ type: "custom", formulae: ["AND(INT(J2)=J2,ABS(J2)<=4294967295,COUNTA(K2)=0)"] });
        expect(ws.getCell(2, SET_COL).dataValidation).toMatchObject({ type: "custom", formulae: ["AND(INT(K2)=K2,K2>=0,K2<=4294967295,COUNTA(J2)=0)"] });
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- conditionalFormattings / sheetProtection are not in the typings
        const sheet = ws as any;
        expect(sheet.conditionalFormattings[0]).toMatchObject({ ref: expect.stringMatching(/^A2:K\d+$/), rules: [{ type: "expression", formulae: ['AND($J2<>"",$K2<>"")'] }] });
        expect(sheet.sheetProtection?.sheet).toBe(true);
        expect((ws.getCell(3, 1).fill as ExcelJS.FillPattern).fgColor?.argb).toBe("FFE6EEF8"); // 2nd product shaded
        const meta = wb.getWorksheet("Meta")!;
        expect(meta.getCell("B1").value).toBe("vendo.stock.v2");
        expect(meta.getSheetValues().some((r) => (r as unknown[])?.[1] === "sheetId")).toBe(true);
    });

    it("every download gets its own sheet id", async () => {
        const sheetId = async () => {
            const wb = await buildStockWorkbook([]);
            const row = wb.getWorksheet("Meta")!.getSheetValues().find((r) => (r as unknown[])?.[1] === "sheetId") as unknown[];
            return row[2];
        };
        const first = await sheetId();
        expect(first).toEqual(expect.stringMatching(/^[0-9a-f-]{36}$/));
        expect(await sheetId()).not.toBe(first);
    });
});
