import ExcelJS from "exceljs";
import { Response } from "express";
import { ColumnDef, NUMBER_FORMATS, toCellValue, widthOf } from "./columns";
import { META_SHEET } from "./read";

// Writing .xlsx files (EXCEL-TEMPLATES-PLAN.md, Phase 0.2).
//
//   In memory (templates, small reports):  const wb = new ExcelJS.Workbook(); addSheet(wb, ...); await sendWorkbook(res, name, wb)
//   Streamed (orders, customers):          await streamWorkbook(res, name, async (wb) => { const s = addSheet(wb, ...); ...; s.done(); })
//
// Dates are written as real Excel dates. Excel dates have no time zone: the UTC time is written, so
// headers should say "(UTC)".

export const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

type AnyWorkbook = ExcelJS.Workbook | ExcelJS.stream.xlsx.WorkbookWriter;

export interface SheetWriter<Row> {
    sheet: ExcelJS.Worksheet;
    // `style` runs before a streamed row is written out (after that it can no longer change)
    add(row: Row, style?: (added: ExcelJS.Row) => void): ExcelJS.Row;
    // Streamed workbooks: writes the sheet out. Call once, after the last row (a no-op in memory).
    done(): void;
}

const HEADER_FILL: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEFF1F5" } };

// A sheet with a bold, frozen header row and filter arrows, column widths and number formats.
export function addSheet<Row>(workbook: AnyWorkbook, name: string, columns: ColumnDef<Row>[]): SheetWriter<Row> {
    const sheet = workbook.addWorksheet(name, { views: [{ state: "frozen", ySplit: 1 }] }) as ExcelJS.Worksheet;
    sheet.columns = columns.map((c) => ({
        header: c.header,
        key: c.key,
        width: widthOf(c as ColumnDef<never>),
        style: NUMBER_FORMATS[c.kind] ? { numFmt: NUMBER_FORMATS[c.kind] } : {},
    }));
    const header = sheet.getRow(1);
    header.eachCell((cell) => {
        cell.font = { bold: true };
        cell.fill = HEADER_FILL;
        cell.numFmt = "@";
    });
    sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };

    const streamed = typeof (sheet as unknown as { commit?: unknown }).commit === "function";
    return {
        sheet,
        add(row: Row, style?: (added: ExcelJS.Row) => void) {
            const values = columns.map((c) => toCellValue(c.kind, c.get ? c.get(row) : (row as Record<string, unknown>)[c.key]));
            const added = sheet.addRow(values);
            style?.(added);
            if (streamed) added.commit();
            return added;
        },
        done() {
            if (streamed) (sheet as unknown as { commit(): void }).commit();
        },
    };
}

// Alternating shading by group (e.g. the variants of one product): every other group gets a light blue
// background, so it is visible where one group ends and the next begins. It is formatting only: it moves
// with the rows when they are sorted and does not change what an import reads.
export const BAND_FILL: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE6EEF8" } }; // light blue: unlike the grey header

export function createBander<Key>() {
    let current: Key | undefined;
    let shaded = true; // flipped before the first group, which stays white
    let started = false;
    // Call once per row, in order. Returns a `style` callback for SheetWriter.add.
    return (key: Key, columnCount: number) => {
        if (!started || key !== current) {
            shaded = !shaded;
            current = key;
            started = true;
        }
        const shade = shaded;
        return (row: ExcelJS.Row) => {
            if (!shade) return;
            for (let i = 1; i <= columnCount; i++) row.getCell(i).fill = BAND_FILL;
        };
    };
}

// "Orders 2026/12" -> "Orders_2026-12": only characters that are safe in a Content-Disposition header.
export const safeFilename = (name: string) => name.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/_+/g, "_");

const today = () => new Date().toISOString().slice(0, 10);
// "orders" -> "orders_2026-12-29.xlsx"
export const datedFilename = (base: string) => safeFilename(`${base}_${today()}.xlsx`);

function setDownloadHeaders(res: Response, filename: string) {
    res.setHeader("Content-Type", XLSX_MIME);
    res.setHeader("Content-Disposition", `attachment; filename="${safeFilename(filename)}"`);
    res.setHeader("Cache-Control", "no-store"); // exports can hold personal data
}

function clearDownloadHeaders(res: Response) {
    for (const name of ["Content-Type", "Content-Disposition", "Cache-Control"]) res.removeHeader(name);
}

// Sends a workbook built in memory.
export async function sendWorkbook(res: Response, filename: string, workbook: ExcelJS.Workbook): Promise<void> {
    const buffer = await workbook.xlsx.writeBuffer(); // built fully first, so an error can still become a JSON response
    setDownloadHeaders(res, filename);
    res.status(200).end(Buffer.from(buffer as ArrayBuffer));
}

// Streams a workbook straight to the response, for large exports: rows are not kept in memory.
// Do every check that can fail with a 4xx (row caps, ...) BEFORE calling this. An error after the first
// bytes were sent cannot become a JSON response any more: the errorHandler closes the connection, so
// the download fails instead of leaving a broken file.
export async function streamWorkbook(res: Response, filename: string, build: (workbook: ExcelJS.stream.xlsx.WorkbookWriter) => Promise<void>): Promise<void> {
    setDownloadHeaders(res, filename);
    res.status(200);
    const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: res, useStyles: true, useSharedStrings: false });
    try {
        await build(workbook);
        await workbook.commit(); // ends the response
    } catch (error) {
        if (!res.headersSent) clearDownloadHeaders(res);
        throw error;
    }
}

// ── Templates (in-memory workbooks only) ─────────────────────────────────────────────────────────

// How many rows of a template get the dropdowns and the unlocked editable cells.
export const TEMPLATE_ROWS = 5000;

// A hidden sheet with the dropdown sources, one list per column: { Categories: ["Clothing", ...] }.
// Returns the range of each list, for ColumnDef.list ("Lists!$A$2:$A$12").
export function addListsSheet(workbook: ExcelJS.Workbook, lists: Record<string, string[]>): Record<string, string> {
    const sheet = workbook.addWorksheet("Lists", { state: "veryHidden" });
    const ranges: Record<string, string> = {};
    Object.entries(lists).forEach(([name, values], i) => {
        const column = i + 1;
        const letter = sheet.getColumn(column).letter;
        sheet.getCell(1, column).value = name;
        values.forEach((value, j) => (sheet.getCell(j + 2, column).value = value));
        // An empty list still needs a valid range (one empty cell)
        ranges[name] = `Lists!$${letter}$2:$${letter}$${Math.max(2, values.length + 1)}`;
    });
    return ranges;
}

// Dropdowns (ColumnDef.list) and header notes (ColumnDef.note) for a template sheet made by addSheet().
// `strict: false` on a list lets the cell hold other values too (a suggestion, not a rule).
export function addTemplateHelp(sheet: ExcelJS.Worksheet, columns: ColumnDef<never>[], options: { strictLists?: boolean; rows?: number } = {}) {
    const lastRow = Math.max(options.rows ?? 0, TEMPLATE_ROWS) + 1; // the rules cover the data and room to add rows
    columns.forEach((column, i) => {
        const letter = sheet.getColumn(i + 1).letter;
        if (column.note) sheet.getCell(1, i + 1).note = column.note;
        if (column.min !== undefined && column.kind === "int") {
            // @ts-expect-error dataValidations is missing from exceljs' Worksheet typings, but exists at runtime
            sheet.dataValidations.add(`${letter}2:${letter}${lastRow}`, {
                type: "whole",
                operator: "greaterThanOrEqual",
                allowBlank: true,
                formulae: [column.min],
                showErrorMessage: true,
                errorStyle: "stop",
                error: `Enter a whole number of ${column.min} or more.`,
            });
        }
        if (!column.list) return;
        const formula = Array.isArray(column.list) ? `"${column.list.join(",")}"` : column.list;
        const strict = column.strictList ?? options.strictLists ?? true;
        // @ts-expect-error dataValidations is missing from exceljs' Worksheet typings, but exists at runtime
        sheet.dataValidations.add(`${letter}2:${letter}${lastRow}`, {
            type: "list",
            allowBlank: true,
            formulae: [formula],
            showErrorMessage: strict,
            errorStyle: "stop",
            error: "Choose a value from the list.",
        });
    });
}

// Locks every cell except the editable columns, so an admin cannot change read-only columns by mistake.
// No password: this prevents mistakes, it is not a security measure (the import checks everything anyway).
export async function protectExceptEditable(sheet: ExcelJS.Worksheet, columns: ColumnDef<never>[]): Promise<void> {
    columns.forEach((column, i) => {
        if (!column.editable) return;
        const col = sheet.getColumn(i + 1);
        col.protection = { locked: false }; // empty cells below the data follow the column style
        col.eachCell({ includeEmpty: true }, (cell, rowNumber) => {
            if (rowNumber > 1) cell.protection = { locked: false };
        });
    });
    await sheet.protect("", { selectLockedCells: true, selectUnlockedCells: true, autoFilter: true, sort: true, formatColumns: true });
}

// A custom Excel rule for the cells of one column (rows 2..lastRow), e.g. "either this column or that one".
// `formula` is written for row 2 without "=" (e.g. "AND(INT(J2)=J2,COUNTA(K2)=0)"); Excel shifts it per row.
// Excel checks typed values only, not pasted ones: the import must check the same rule.
export function addCellRule(sheet: ExcelJS.Worksheet, column: number, lastRow: number, formula: string, error: string) {
    const letter = sheet.getColumn(column).letter;
    // @ts-expect-error dataValidations is missing from exceljs' Worksheet typings, but exists at runtime
    sheet.dataValidations.add(`${letter}2:${letter}${lastRow}`, { type: "custom", allowBlank: true, formulae: [formula], showErrorMessage: true, errorStyle: "stop", error });
}

// Shows cells in red while `formula` (for row 2, without "=") is true for their row; also after a paste.
export function highlightRowsWhen(sheet: ExcelJS.Worksheet, range: string, formula: string) {
    sheet.addConditionalFormatting({
        ref: range,
        rules: [{ type: "expression", priority: 1, formulae: [formula], style: { fill: { type: "pattern", pattern: "solid", bgColor: { argb: "FFFFC7CE" } }, font: { color: { argb: "FF9C0006" } } } }],
    });
}

// Marks which kind of Vendo file this is (read back with fileKindOf() in read.ts).
export function addMetaSheet(workbook: ExcelJS.Workbook, kind: string, extra: Record<string, string> = {}) {
    const sheet = workbook.addWorksheet(META_SHEET, { state: "veryHidden" });
    [["kind", kind], ["createdAt", new Date().toISOString()], ...Object.entries(extra)].forEach(([k, v], i) => {
        sheet.getCell(i + 1, 1).value = k;
        sheet.getCell(i + 1, 2).value = v;
    });
}
