// Column definitions shared by the Excel writer (exports, templates) and reader (imports).
// EXCEL-TEMPLATES-PLAN.md, Phase 0.2.

// "any": written as it is (number, text or date), for columns that mix kinds, e.g. the "Value" column of a
// summary sheet; give such cells their number format one by one (SheetWriter.add returns the row).
export type CellKind = "text" | "int" | "decimal" | "money" | "percent" | "date" | "bool" | "any";

export interface ColumnDef<Row = unknown> {
    key: string; // stable id, also used in error reports
    header: string; // text in row 1; the reader matches headers by this, case-insensitively
    kind: CellKind;
    width?: number;
    get?: (row: Row) => unknown; // export: the value of this column for a row
    required?: boolean; // import: the header must be present and the cell filled
    requiredHeader?: boolean; // import: the header must be present, cells may be blank
    aliases?: string[]; // import: other headers accepted for this column (e.g. from older files)
    editable?: boolean; // templates: left unlocked when the sheet is protected
    list?: string | string[]; // templates: dropdown of literal values, or a range like "Lists!$A$2:$A$200"
    strictList?: boolean; // templates: false = the dropdown only suggests, other values may be typed (default: strict)
    note?: string; // templates: help text, as a comment on the header cell
    min?: number; // templates, int columns: Excel only accepts whole numbers >= min in the cell
}

// Margins are stored as 0-999.99 (percent points), not as fractions, so the "%" is a literal.
export const NUMBER_FORMATS: Record<CellKind, string | undefined> = {
    text: "@",
    int: "0",
    decimal: "0.00",
    money: "#,##0.00",
    percent: '0.0"%"',
    date: "yyyy-mm-dd hh:mm",
    bool: undefined,
    any: undefined,
};

const DEFAULT_WIDTHS: Record<CellKind, number> = { text: 20, int: 10, decimal: 12, money: 12, percent: 10, date: 18, bool: 8, any: 16 };
export const widthOf = (column: ColumnDef<never>) => column.width ?? Math.max(DEFAULT_WIDTHS[column.kind], column.header.length + 2);

// The value written into a cell. DECIMAL columns come back from mysql2 as strings; they are written as
// numbers so Excel can sum them. Text is always a plain string (never a formula).
export function toCellValue(kind: CellKind, value: unknown): string | number | boolean | Date | null {
    if (value === null || value === undefined || value === "") return null;
    switch (kind) {
        case "int":
        case "decimal":
        case "money":
        case "percent": {
            const n = typeof value === "number" ? value : Number(value);
            return Number.isFinite(n) ? n : null;
        }
        case "date": {
            const d = value instanceof Date ? value : new Date(String(value));
            return Number.isNaN(d.getTime()) ? null : d;
        }
        case "bool":
            return value ? "Yes" : "No";
        case "any":
            return typeof value === "number" || typeof value === "boolean" || value instanceof Date ? value : String(value);
        case "text":
        default:
            return String(value);
    }
}
