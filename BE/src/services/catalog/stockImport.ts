import ExcelJS from "exceljs";
import { QueryTypes, Transaction, UniqueConstraintError } from "sequelize";
import sequelize from "../../config/database";
import { BadRequestError } from "../../errors/AppError";
import { ColumnDef } from "../../lib/excel/columns";
import { fileKindOf, metaValue, readSheet, readWorkbook, RowProblem, SheetRow } from "../../lib/excel/read";
import { hasErrors, sortAndCap } from "../../lib/excel/zodToRows";
import { StockSheetImport } from "../../models/stockSheetImport.model";
import { deactivateSoldOut, recomputeProductAggregates } from "./aggregates";
import { MAX_STOCK, MAX_STOCK_ROWS, STOCK_FILE_KINDS, STOCK_SHEET } from "./stockSheet";

// Importing the stock sheet (EXCEL-TEMPLATES-PLAN.md, Phase 5.2). Per row, ONE of:
//   Add / remove   +20 / -2: added to the stock as it is at the moment of the import (deliveries)
//   Set stock to   80: the stock becomes 80 (a count); refused if the stock changed since the export,
//                  unless `force`
//
//   1. read the file (a Vendo stock sheet, or any sheet with the same headers)
//   2. planStock(): check every row against the variants, without changing anything
//   3. applyStock(): in ONE transaction, lock the variants, check again, write the new stock, recompute the
//      products and apply "active only with stock". A dry run (the "Check file" step) runs the same
//      transaction and rolls it back, so its summary is exactly what the import will do.
// All rows are saved, or none. A sheet with Add / remove values can be imported only once (StockSheetImports).

// Only these columns are read; the others (product name, ...) are for the admin.
const IMPORT_COLUMNS: ColumnDef<never>[] = [
    { key: "variantId", header: "Variant ID", kind: "int" },
    { key: "sku", header: "SKU", kind: "text" },
    { key: "stockAtExport", header: "Stock at export", kind: "int" },
    { key: "add", header: "Add / remove", kind: "int", aliases: ["Add/remove", "Add or remove", "Add"] },
    // "New stock": the single column of stock sheets downloaded before the two columns existed (v1)
    { key: "setTo", header: "Set stock to", kind: "int", aliases: ["New stock", "Set to"] },
];

export interface KnownVariant {
    id: number;
    productId: number;
    productName: string;
    label: string | null; // "Red / M"; null without options
    sku: string | null;
    stock: number;
    archived: boolean;
}

export interface PlannedChange {
    row: number;
    variantId: number;
    productId: number;
    mode: "add" | "set";
    amount: number; // add: the change (+20 / -2); set: the new stock
    from: number;
    to: number;
    stockAtExport?: number;
}

// One line of the changes list shown by "Check file"
export interface StockChangeLine {
    row: number;
    sku: string | null;
    product: string;
    variant: string | null;
    mode: "add" | "set";
    from: number;
    to: number;
}

export interface StockImportSummary {
    rows: number; // rows read (non-empty)
    changes: number; // variants whose stock changes
    added: number; // of which by Add / remove
    set: number; // of which by Set stock to
    unchanged: number; // +0, or Set stock to = the current stock
    blank: number; // both columns blank
    productsAffected: number;
    overwritten: number; // Set stock to on a stock that changed since the export, overwritten on request
    deactivated: { id: number; name: string }[]; // stock became 0: made inactive
    inactiveWithStock: { id: number; name: string }[]; // inactive products that have stock now (not reactivated)
    zeroedInCarts: { variants: number; carts: number }; // variants set to 0 that are in carts
    lines: StockChangeLine[]; // every change, in sheet order (at most MAX_LINES)
    linesTruncated: boolean;
}

export interface StockImportResult {
    dryRun: boolean;
    ok: boolean;
    summary: StockImportSummary;
    problems: RowProblem[];
    problemsTruncated: boolean;
}

const MAX_LINES = 1000;

const emptySummary = (rows = 0): StockImportSummary => ({
    rows,
    changes: 0,
    added: 0,
    set: 0,
    unchanged: 0,
    blank: 0,
    productsAffected: 0,
    overwritten: 0,
    deactivated: [],
    inactiveWithStock: [],
    zeroedInCarts: { variants: 0, carts: 0 },
    lines: [],
    linesTruncated: false,
});

// ── 2. Planning (pure: no database) ──────────────────────────────────────────────────────────────

const OVERWRITE_HINT = 'Tick "Overwrite even if the stock changed since the export" to set it anyway, or use Add / remove.';
export const BOTH_FILLED = "Fill in either Add / remove or Set stock to, not both";

export interface StockPlan {
    changes: PlannedChange[];
    unchanged: number;
    blank: number;
    overwritten: number;
    problems: RowProblem[];
}

export function planStock(rows: SheetRow[], sheet: string, variants: { byId: Map<number, KnownVariant>; bySku: Map<string, KnownVariant> }, force: boolean): StockPlan {
    const problems: RowProblem[] = [];
    const problem = (row: number, column: string | null, message: string, severity?: "warning") => problems.push({ sheet, row, column, message, ...(severity ? { severity } : {}) });
    const changes: PlannedChange[] = [];
    const firstRowOf = new Map<number, number>(); // variant id -> row
    let unchanged = 0;
    let blank = 0;
    let overwritten = 0;

    for (const { rowNumber: row, values } of rows) {
        const add = values.add as number | undefined;
        const setTo = values.setTo as number | undefined;
        if (add === undefined && setTo === undefined) {
            blank++; // no change asked (a bad value was already reported by readSheet)
            continue;
        }
        if (add !== undefined && setTo !== undefined) {
            problem(row, "Add / remove", BOTH_FILLED);
            continue;
        }
        const column = add !== undefined ? "Add / remove" : "Set stock to";
        if (setTo !== undefined && setTo < 0) {
            problem(row, column, "must be 0 or more (to remove stock, use Add / remove with a minus, e.g. -2)");
            continue;
        }
        if (Math.abs(add ?? setTo ?? 0) > MAX_STOCK) {
            problem(row, column, "is too large");
            continue;
        }

        const id = values.variantId as number | undefined;
        const sku = values.sku === undefined ? undefined : String(values.sku).trim();
        let variant: KnownVariant | undefined;
        if (id !== undefined) {
            variant = variants.byId.get(id);
            if (!variant) {
                problem(row, "Variant ID", "No variant with this ID");
                continue;
            }
            // The SKU column is locked in our sheet: a different SKU means the row was typed or pasted wrongly
            if (sku && sku.toLowerCase() !== (variant.sku ?? "").toLowerCase()) {
                problem(row, "SKU", variant.sku ? `does not match variant ${id}, whose SKU is "${variant.sku}"` : `does not match variant ${id}, which has no SKU`);
                continue;
            }
        } else if (sku) {
            variant = variants.bySku.get(sku.toLowerCase());
            if (!variant) {
                problem(row, "SKU", "No variant with this SKU");
                continue;
            }
        } else {
            problem(row, "Variant ID", "A Variant ID or a SKU is needed to find the variant");
            continue;
        }

        if (variant.archived) {
            problem(row, "Variant ID", `This variant was removed from "${variant.productName}"`);
            continue;
        }
        const first = firstRowOf.get(variant.id);
        if (first !== undefined) {
            problem(row, "Variant ID", `The same variant is also on row ${first}`);
            continue;
        }
        firstRowOf.set(variant.id, row);

        const stockAtExport = values.stockAtExport as number | undefined;
        const changedSinceExport = stockAtExport !== undefined && stockAtExport !== variant.stock;

        if (add !== undefined) {
            const to = variant.stock + add;
            if (to < 0) {
                problem(row, "Add / remove", `would make the stock ${to}: it is ${variant.stock}`);
                continue;
            }
            if (changedSinceExport) {
                problem(row, "Stock at export", `Stock changed since the export (it is ${variant.stock} now): ${add > 0 ? `${add} will be added to` : `${-add} will be removed from`} ${variant.stock}`, "warning");
            }
            if (add === 0) {
                unchanged++;
                continue;
            }
            changes.push({ row, variantId: variant.id, productId: variant.productId, mode: "add", amount: add, from: variant.stock, to, stockAtExport });
            continue;
        }

        // Set stock to
        if (changedSinceExport) {
            if (!force) {
                problem(row, "Stock at export", `Stock changed since the export: it is ${variant.stock} now (orders came in or it was edited). ${OVERWRITE_HINT}`);
                continue;
            }
            overwritten++;
            problem(row, "Stock at export", `Stock changed since the export (it is ${variant.stock} now); it will be set to ${setTo}`, "warning");
        }
        if (setTo === variant.stock) {
            unchanged++;
            continue;
        }
        changes.push({ row, variantId: variant.id, productId: variant.productId, mode: "set", amount: setTo!, from: variant.stock, to: setTo!, stockAtExport });
    }
    return { changes, unchanged, blank, overwritten, problems };
}

// ── 3. Applying ──────────────────────────────────────────────────────────────────────────────────

// Thrown inside the transaction to roll it back: a dry run, or stock that changed while checking.
class RollBack extends Error {
    constructor(
        readonly summary: StockImportSummary | null,
        readonly problems: RowProblem[] = [],
    ) {
        super("rollback");
    }
}

const UPDATE_CHUNK = 500;

const importedMessage = (record: { createdAt: Date }) =>
    `This sheet was already imported on ${record.createdAt.toISOString().slice(0, 16).replace("T", " ")} (UTC). Importing its Add / remove values again would add them a second time. Download a new stock sheet.`;

export interface ApplyOptions {
    sheet: string;
    rows: number;
    unchanged: number;
    blank: number;
    force: boolean;
    dryRun: boolean;
    sheetId: string | null; // recorded when the import has Add / remove values
    userId: number | null;
    variants: Map<number, KnownVariant>; // for the changes list
}

export async function applyStock(plan: { changes: PlannedChange[]; overwritten: number }, options: ApplyOptions): Promise<{ summary: StockImportSummary | null; problems: RowProblem[] }> {
    const { changes } = plan;
    try {
        return await sequelize.transaction(async (t: Transaction) => {
            const ids = [...new Set(changes.map((c) => c.variantId))].sort((a, b) => a - b);
            // Lock the variants (in id order, like checkout, so the two cannot deadlock) and check again:
            // an order may have come in since the rows were checked.
            const locked = await sequelize.query<{ id: number; stock: number }>(
                `SELECT id, stock FROM ProductVariants WHERE id IN (:ids) AND archivedAt IS NULL ORDER BY id FOR UPDATE`,
                { replacements: { ids }, type: QueryTypes.SELECT, transaction: t },
            );
            const current = new Map(locked.map((v) => [v.id, Number(v.stock)]));
            const conflicts: RowProblem[] = [];
            for (const c of changes) {
                const now = current.get(c.variantId);
                if (now === undefined) {
                    conflicts.push({ sheet: options.sheet, row: c.row, column: "Variant ID", message: "This variant was removed meanwhile" });
                } else if (c.mode === "add") {
                    // Added to the stock as it is now, so orders since the check are kept
                    c.from = now;
                    c.to = now + c.amount;
                    if (c.to < 0) conflicts.push({ sheet: options.sheet, row: c.row, column: "Add / remove", message: `would make the stock ${c.to}: it is ${now} now (orders came in)` });
                } else if (!options.force && c.stockAtExport !== undefined && now !== c.stockAtExport) {
                    conflicts.push({ sheet: options.sheet, row: c.row, column: "Stock at export", message: `Stock changed since the export: it is ${now} now. ${OVERWRITE_HINT}` });
                } else c.from = now;
            }
            if (conflicts.length) throw new RollBack(null, conflicts);

            for (let i = 0; i < changes.length; i += UPDATE_CHUNK) {
                const chunk = changes.slice(i, i + UPDATE_CHUNK);
                const replacements: Record<string, number | number[]> = { ids: chunk.map((c) => c.variantId) };
                const cases = chunk.map((c, j) => {
                    replacements[`id${j}`] = c.variantId;
                    replacements[`to${j}`] = c.to;
                    return `WHEN :id${j} THEN :to${j}`;
                });
                await sequelize.query(`UPDATE ProductVariants SET stock = CASE id ${cases.join(" ")} END WHERE id IN (:ids)`, {
                    replacements,
                    type: QueryTypes.UPDATE,
                    transaction: t,
                });
            }

            const productIds = [...new Set(changes.map((c) => c.productId))].sort((a, b) => a - b);
            await recomputeProductAggregates(productIds, t);
            const deactivated = await deactivateSoldOut(productIds, t);
            const inactiveWithStock = productIds.length
                ? await sequelize.query<{ id: number; name: string }>(`SELECT id, name FROM Products WHERE id IN (:ids) AND isActive = 0 AND stock > 0 ORDER BY id`, {
                      replacements: { ids: productIds },
                      type: QueryTypes.SELECT,
                      transaction: t,
                  })
                : [];
            const zeroed = changes.filter((c) => c.to === 0 && c.from > 0).map((c) => c.variantId);
            const [inCarts] = zeroed.length
                ? await sequelize.query<{ variants: string | number; carts: string | number }>(
                      `SELECT COUNT(DISTINCT variantId) AS variants, COUNT(DISTINCT cartId) AS carts FROM CartProducts WHERE variantId IN (:ids)`,
                      { replacements: { ids: zeroed }, type: QueryTypes.SELECT, transaction: t },
                  )
                : [{ variants: 0, carts: 0 }];

            // A sheet with Add / remove values may be imported only once. In the same transaction: if two
            // admins import the same sheet at once, the second insert fails and its import is rolled back.
            const hasAdds = changes.some((c) => c.mode === "add");
            if (hasAdds && options.sheetId && !options.dryRun) {
                try {
                    await StockSheetImport.create({ sheetId: options.sheetId, importedBy: options.userId, changes: changes.length }, { transaction: t });
                } catch (error) {
                    if (error instanceof UniqueConstraintError) {
                        const message = "This sheet was imported a moment ago (by another admin or another tab). Importing its Add / remove values again would add them a second time. Download a new stock sheet.";
                        throw new RollBack(null, [{ sheet: options.sheet, row: 1, column: null, message }]);
                    }
                    throw error;
                }
            }

            const lines = changes.slice(0, MAX_LINES).map((c) => {
                const v = options.variants.get(c.variantId);
                return { row: c.row, sku: v?.sku ?? null, product: v?.productName ?? "", variant: v?.label ?? null, mode: c.mode, from: c.from, to: c.to };
            });
            const summary: StockImportSummary = {
                rows: options.rows,
                changes: changes.length,
                added: changes.filter((c) => c.mode === "add").length,
                set: changes.filter((c) => c.mode === "set").length,
                unchanged: options.unchanged,
                blank: options.blank,
                productsAffected: productIds.length,
                overwritten: plan.overwritten,
                deactivated,
                inactiveWithStock: inactiveWithStock.map((p) => ({ id: p.id, name: p.name })),
                zeroedInCarts: { variants: Number(inCarts.variants), carts: Number(inCarts.carts) },
                lines,
                linesTruncated: changes.length > MAX_LINES,
            };
            if (options.dryRun) throw new RollBack(summary); // "Check file": show what would happen, keep nothing
            return { summary, problems: [] as RowProblem[] };
        });
    } catch (error) {
        if (error instanceof RollBack) return { summary: error.summary, problems: error.problems };
        throw error;
    }
}

// ── 1. The whole import ──────────────────────────────────────────────────────────────────────────

async function loadKnownVariants(rows: SheetRow[]): Promise<{ byId: Map<number, KnownVariant>; bySku: Map<string, KnownVariant> }> {
    const ids = [...new Set(rows.map((r) => r.values.variantId).filter((v): v is number => typeof v === "number"))];
    const skus = [...new Set(rows.map((r) => r.values.sku).filter((v) => v !== undefined && String(v).trim() !== "").map((v) => String(v).trim()))];
    const conditions = [ids.length ? "v.id IN (:ids)" : null, skus.length ? "v.sku IN (:skus)" : null].filter(Boolean);
    const found = conditions.length
        ? await sequelize.query<{ id: number; productId: number; sku: string | null; stock: number; archivedAt: Date | null; productName: string; label: string | null }>(
              `SELECT v.id, v.productId, v.sku, v.stock, v.archivedAt, p.name AS productName,
                      (SELECT GROUP_CONCAT(ov.value ORDER BY o.position, o.id SEPARATOR ' / ')
                         FROM ProductVariantValues vv
                         JOIN ProductOptionValues ov ON ov.id = vv.optionValueId
                         JOIN ProductOptions o ON o.id = ov.optionId
                        WHERE vv.variantId = v.id) AS label
                 FROM ProductVariants v JOIN Products p ON p.id = v.productId
                WHERE ${conditions.join(" OR ")}`,
              { replacements: { ids, skus }, type: QueryTypes.SELECT },
          )
        : [];
    const known = found.map((v) => ({ id: v.id, productId: v.productId, productName: v.productName, label: v.label ?? null, sku: v.sku, stock: Number(v.stock), archived: v.archivedAt !== null }));
    return {
        byId: new Map(known.map((v) => [v.id, v])),
        // archived variants have no SKU (it is cleared when they are archived)
        bySku: new Map(known.filter((v) => v.sku).map((v) => [v.sku!.toLowerCase(), v])),
    };
}

// The sheet to read: "Stock", else the first visible sheet (a file made by hand).
function stockSheetName(workbook: ExcelJS.Workbook): string {
    if (workbook.getWorksheet(STOCK_SHEET)) return STOCK_SHEET;
    return (workbook.worksheets.find((s) => s.state === "visible") ?? workbook.worksheets[0])?.name ?? STOCK_SHEET;
}

export async function importStockFile(buffer: Buffer, options: { dryRun: boolean; force: boolean; userId?: number | null }): Promise<StockImportResult> {
    const workbook = await readWorkbook(buffer);
    const kind = fileKindOf(workbook);
    if (kind && !STOCK_FILE_KINDS.includes(kind)) {
        throw new BadRequestError("This is not a Vendo stock sheet. Download it from Products > Stock > Download stock sheet.", { code: "WRONG_FILE_KIND" });
    }
    const sheet = stockSheetName(workbook);
    const read = readSheet(workbook, sheet, IMPORT_COLUMNS, { maxRows: MAX_STOCK_ROWS });
    const result = (summary: StockImportSummary, problems: RowProblem[]): StockImportResult => ({
        dryRun: options.dryRun,
        ok: !hasErrors(problems),
        summary,
        ...sortAndCap(problems),
    });
    if (!read.problems.length && !read.found.has("add") && !read.found.has("setTo")) {
        read.problems.push({ sheet, row: 1, column: null, message: 'The columns "Add / remove" and "Set stock to" are missing: the file needs at least one of them' });
    }
    if (hasErrors(read.problems) && read.rows.length === 0) return result(emptySummary(), read.problems);

    const variants = await loadKnownVariants(read.rows);
    const plan = planStock(read.rows, sheet, variants, options.force);
    const problems = [...read.problems, ...plan.problems];

    // A sheet whose Add / remove values were imported already: importing them again would add them twice
    const sheetId = metaValue(workbook, "sheetId");
    if (sheetId && plan.changes.some((c) => c.mode === "add")) {
        const record = await StockSheetImport.findByPk(sheetId);
        if (record) problems.unshift({ sheet, row: 1, column: null, message: importedMessage(record) });
    }

    const counts = { rows: read.rows.length, unchanged: plan.unchanged, blank: plan.blank };
    if (hasErrors(problems) || plan.changes.length === 0) {
        const planned = { changes: plan.changes.length, added: plan.changes.filter((c) => c.mode === "add").length, set: plan.changes.filter((c) => c.mode === "set").length };
        return result({ ...emptySummary(read.rows.length), ...counts, ...planned, overwritten: plan.overwritten }, problems);
    }

    const applied = await applyStock(plan, { sheet, ...counts, force: options.force, dryRun: options.dryRun, sheetId, userId: options.userId ?? null, variants: variants.byId });
    return result(applied.summary ?? { ...emptySummary(read.rows.length), ...counts }, [...problems, ...applied.problems]);
}
