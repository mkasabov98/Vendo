// Excel imports (EXCEL-TEMPLATES-PLAN.md, Phase 0.6). Same shapes as the backend (lib/excel/read.ts).

// "Products, row 14, SKU: already used by 'Blue Hoodie'"
export interface RowProblem {
    sheet: string;
    row: number; // row number in Excel (1 = header)
    column: string | null; // null = the whole row / file
    message: string;
    severity?: "error" | "warning"; // default "error"; only errors block the import
}

// 200 for a dry run and for a successful import; 422 (same body) when the import found problems
// and wrote nothing.
export interface ImportResult<Summary = unknown> {
    dryRun: boolean;
    ok: boolean;
    summary: Summary;
    problems: RowProblem[];
    problemsTruncated?: boolean;
}

export const isError = (p: RowProblem) => p.severity !== "warning";

// An optional table under the summary, e.g. every stock change ("60 → 80 (+20)")
export interface ImportDetails {
    title: string;
    headers: string[];
    rows: string[][];
    note?: string; // e.g. "Only the first 1000 changes are listed"
}
