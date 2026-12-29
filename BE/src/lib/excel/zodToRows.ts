import { ZodError } from "zod";
import { RowProblem } from "./read";

// Where a validation path points in the sheet, e.g. ["variants", 3, "sku"] -> { row: 7, column: "SKU" }.
// Each import supplies its own locate(), because only it knows which row became which part of the document.
export type Locate = (path: PropertyKey[]) => { row: number; column: string | null };

// Turns the issues of a Zod error (the validation schemas in src/validation) into row problems.
export function problemsFromZod(error: ZodError, sheet: string, locate: Locate): RowProblem[] {
    return error.issues.map((issue) => {
        const { row, column } = locate(issue.path);
        return { sheet, row, column, message: issue.message };
    });
}

// Most severe first, then in sheet order; at most `limit`, so a broken file cannot produce a huge response.
export function sortAndCap(problems: RowProblem[], limit = 500): { problems: RowProblem[]; problemsTruncated: boolean } {
    const rank = (p: RowProblem) => (p.severity === "warning" ? 1 : 0);
    const sorted = [...problems].sort((a, b) => rank(a) - rank(b) || a.sheet.localeCompare(b.sheet) || a.row - b.row);
    return { problems: sorted.slice(0, limit), problemsTruncated: sorted.length > limit };
}

export const hasErrors = (problems: RowProblem[]) => problems.some((p) => p.severity !== "warning");
