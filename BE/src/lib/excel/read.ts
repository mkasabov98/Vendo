import ExcelJS from "exceljs";
import { BadRequestError } from "../../errors/AppError";
import { CellKind, ColumnDef } from "./columns";

// Reading uploaded .xlsx files (EXCEL-TEMPLATES-PLAN.md, Phase 0.2).
//
// Columns are found by their header text (case-insensitive), so an admin may reorder columns or add
// their own; unknown columns are ignored. Cell values are normalised to plain values:
//   text -> trimmed string | int / decimal / money / percent -> number | date -> Date | bool -> boolean
// A value that cannot be converted is reported as a problem for that cell, and left out of the row.

// The one error shape of every import: "Products, row 14, SKU: already used by 'Blue Hoodie'".
export interface RowProblem {
    sheet: string;
    row: number; // the row number in Excel (1 = header)
    column: string | null; // the column header; null = the whole row / file
    message: string;
    severity?: "error" | "warning"; // default "error"; only errors block an import
}

export type CellValue = string | number | boolean | Date;

export interface SheetRow {
    rowNumber: number;
    values: Record<string, CellValue | undefined>; // by ColumnDef.key; undefined = empty cell
}

const ZIP_SIGNATURE = Buffer.from([0x50, 0x4b, 0x03, 0x04]); // "PK\3\4": an .xlsx file is a ZIP archive

export async function readWorkbook(buffer: Buffer): Promise<ExcelJS.Workbook> {
    if (buffer.length < 4 || !buffer.subarray(0, 4).equals(ZIP_SIGNATURE)) {
        throw new BadRequestError("This is not a valid .xlsx file. Save it from Excel as 'Excel Workbook (.xlsx)'.");
    }
    const workbook = new ExcelJS.Workbook();
    try {
        // exceljs' typings expect its own Buffer type
        await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer);
    } catch {
        throw new BadRequestError("This .xlsx file could not be read. It may be damaged: save it again from Excel and retry.");
    }
    return workbook;
}

// The plain value of a cell: rich text -> its text, formula -> its cached result, hyperlink -> its text.
function plainValue(value: ExcelJS.CellValue): CellValue | undefined {
    if (value === null || value === undefined) return undefined;
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean" || value instanceof Date) return value;
    if (typeof value === "object") {
        if ("richText" in value) return value.richText.map((part) => part.text).join("");
        if ("formula" in value || "sharedFormula" in value) {
            const result = (value as ExcelJS.CellFormulaValue).result;
            if (result === undefined || result === null || (typeof result === "object" && !(result instanceof Date))) return undefined; // an error like #N/A
            return result as CellValue;
        }
        if ("hyperlink" in value) return typeof value.text === "string" ? value.text : plainValue(value.text as ExcelJS.CellValue);
        if ("error" in value) return undefined;
    }
    return undefined;
}

const TRUE_WORDS = new Set(["yes", "y", "true", "1", "x"]);
const FALSE_WORDS = new Set(["no", "n", "false", "0"]);

// Converts a plain value to the column's kind. Returns { value } or { problem }.
export function convert(kind: CellKind, raw: CellValue): { value: CellValue } | { problem: string } {
    switch (kind) {
        case "text": {
            const text = raw instanceof Date ? raw.toISOString() : String(raw).trim();
            return { value: text };
        }
        case "int":
        case "decimal":
        case "money":
        case "percent": {
            // "12" typed in a text cell, "1,250.50" with a thousands separator, "15%" in a percent column
            const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw.trim().replace(/,/g, "").replace(/%$/, "")) : NaN;
            if (!Number.isFinite(n) || (typeof raw === "string" && raw.trim() === "")) return { problem: "must be a number" };
            if (kind === "int" && !Number.isInteger(n)) return { problem: "must be a whole number" };
            return { value: n };
        }
        case "date": {
            if (raw instanceof Date) return { value: raw };
            const d = typeof raw === "string" && /^\d{4}-\d{2}-\d{2}/.test(raw.trim()) ? new Date(raw.trim()) : null;
            return d && !Number.isNaN(d.getTime()) ? { value: d } : { problem: "must be a date (YYYY-MM-DD)" };
        }
        case "any":
            return { value: typeof raw === "string" ? raw.trim() : raw };
        case "bool": {
            const word = String(raw).trim().toLowerCase();
            if (TRUE_WORDS.has(word)) return { value: true };
            if (FALSE_WORDS.has(word)) return { value: false };
            return { problem: "must be Yes or No" };
        }
    }
}

const headerKey = (text: string) => text.trim().toLowerCase().replace(/\s+/g, " ");

export interface ReadSheetResult {
    rows: SheetRow[];
    problems: RowProblem[];
    found: Set<string>; // keys of the columns whose header was found
}

// Reads the rows of one sheet. Empty rows are skipped; reading stops with a problem after `maxRows` rows.
// Required columns must have a header, and a value in every row.
export function readSheet(workbook: ExcelJS.Workbook, sheetName: string, columns: ColumnDef<never>[], options: { maxRows: number }): ReadSheetResult {
    const problems: RowProblem[] = [];
    const sheet = workbook.worksheets.find((s) => s.name.trim().toLowerCase() === sheetName.toLowerCase()) ?? null;
    if (!sheet) {
        return { rows: [], found: new Set(), problems: [{ sheet: sheetName, row: 1, column: null, message: `The sheet "${sheetName}" is missing. Use the template.` }] };
    }

    // Header row: column header -> column number
    const byHeader = new Map<string, number>();
    sheet.getRow(1).eachCell((cell, colNumber) => {
        const text = plainValue(cell.value);
        if (typeof text === "string" && text.trim()) byHeader.set(headerKey(text), colNumber);
    });
    const positions = new Map<string, number>(); // column key -> column number
    for (const column of columns) {
        const at = [column.header, ...(column.aliases ?? [])].map((h) => byHeader.get(headerKey(h))).find((n) => n !== undefined);
        if (at !== undefined) positions.set(column.key, at);
        else if (column.required || column.requiredHeader) problems.push({ sheet: sheet.name, row: 1, column: column.header, message: `The column "${column.header}" is missing` });
    }
    const found = new Set(positions.keys());
    if (problems.length) return { rows: [], problems, found };

    const rows: SheetRow[] = [];
    for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber++) {
        const row = sheet.getRow(rowNumber);
        const values: SheetRow["values"] = {};
        let filled = false;
        const cellProblems: RowProblem[] = [];
        for (const column of columns) {
            const at = positions.get(column.key);
            if (at === undefined) continue;
            const raw = plainValue(row.getCell(at).value);
            if (raw === undefined || (typeof raw === "string" && raw.trim() === "")) continue;
            filled = true;
            const converted = convert(column.kind, raw);
            if ("problem" in converted) cellProblems.push({ sheet: sheet.name, row: rowNumber, column: column.header, message: converted.problem });
            else values[column.key] = converted.value;
        }
        if (!filled) continue; // an empty row

        if (rows.length >= options.maxRows) {
            problems.push({ sheet: sheet.name, row: rowNumber, column: null, message: `Too many rows: at most ${options.maxRows} per file` });
            break;
        }
        for (const column of columns) {
            if (column.required && positions.has(column.key) && values[column.key] === undefined && !cellProblems.some((p) => p.column === column.header)) {
                cellProblems.push({ sheet: sheet.name, row: rowNumber, column: column.header, message: "is required" });
            }
        }
        problems.push(...cellProblems);
        rows.push({ rowNumber, values });
    }
    return { rows, problems, found };
}

// A hidden "Meta" sheet marks which kind of Vendo file this is (e.g. "vendo.stock.v1"), so the stock
// upload can refuse the products template and vice versa.
export const META_SHEET = "Meta";

export function fileKindOf(workbook: ExcelJS.Workbook): string | null {
    return metaValue(workbook, "kind");
}

// A value of the Meta sheet (key in column A, value in column B), e.g. "sheetId"
export function metaValue(workbook: ExcelJS.Workbook, key: string): string | null {
    const meta = workbook.getWorksheet(META_SHEET);
    if (!meta) return null;
    for (let row = 1; row <= meta.rowCount; row++) {
        if (plainValue(meta.getCell(row, 1).value) === key) {
            const value = plainValue(meta.getCell(row, 2).value);
            return typeof value === "string" && value ? value : null;
        }
    }
    return null;
}
