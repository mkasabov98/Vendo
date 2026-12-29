// A size guide while the admin edits it (PRODUCT-VARIANTS-PLAN-PART2.md Phase 3). Plain TypeScript, tested in
// size-guide.spec.ts, rendered by SizeGuideEditorComponent (categories page and product form).
import { SIZE_GUIDE_LIMITS, SizeGuide } from "../../../../shared/models/size-guide.models";

export interface EditGuide {
    unit: "cm" | "in" | null;
    columns: string[];
    rows: string[][];
    note: string;
}

// A copy of a saved guide (editing never changes the original until saved)
export function editGuide(guide: SizeGuide): EditGuide {
    return { unit: guide.unit, columns: [...guide.columns], rows: guide.rows.map((r) => [...r]), note: guide.note ?? "" };
}

// A new guide: one row per size (e.g. the product's or the category template's Size values)
export function starterGuide(sizes: string[]): EditGuide {
    const list = sizes.length ? sizes : ["S", "M", "L"];
    return { unit: "cm", columns: ["Size", "Chest", "Waist", "Length"], rows: list.map((s) => [s, "", "", ""]), note: "" };
}

export function addRow(guide: EditGuide): void {
    if (guide.rows.length < SIZE_GUIDE_LIMITS.maxRows) guide.rows.push(guide.columns.map(() => ""));
}

export function removeRow(guide: EditGuide, index: number): void {
    if (guide.rows.length > 1) guide.rows.splice(index, 1);
}

export function addColumn(guide: EditGuide): void {
    if (guide.columns.length >= SIZE_GUIDE_LIMITS.maxColumns) return;
    guide.columns.push("");
    for (const row of guide.rows) row.push("");
}

export function removeColumn(guide: EditGuide, index: number): void {
    if (guide.columns.length <= 1) return;
    guide.columns.splice(index, 1);
    for (const row of guide.rows) row.splice(index, 1);
}

// Client-side version of the backend rules (sizeGuide.schemas.ts); empty rows are dropped on save
export function guideProblems(guide: EditGuide): string[] {
    const problems: string[] = [];
    if (guide.columns.some((c) => !c.trim())) problems.push("Every column needs a heading.");
    if (guide.columns.length > SIZE_GUIDE_LIMITS.maxColumns) problems.push(`At most ${SIZE_GUIDE_LIMITS.maxColumns} columns.`);
    const rows = guide.rows.filter((r) => r.some((c) => c.trim()));
    if (rows.length === 0) problems.push("Fill in at least one row.");
    if (rows.length > SIZE_GUIDE_LIMITS.maxRows) problems.push(`At most ${SIZE_GUIDE_LIMITS.maxRows} rows.`);
    if ([...guide.columns, ...guide.rows.flat()].some((c) => c.trim().length > SIZE_GUIDE_LIMITS.maxCell)) problems.push(`Cells are at most ${SIZE_GUIDE_LIMITS.maxCell} characters.`);
    if (guide.note.trim().length > SIZE_GUIDE_LIMITS.maxNote) problems.push(`The note is at most ${SIZE_GUIDE_LIMITS.maxNote} characters.`);
    return problems;
}

export function guidePayload(guide: EditGuide): SizeGuide {
    return {
        unit: guide.unit,
        columns: guide.columns.map((c) => c.trim()),
        rows: guide.rows.map((r) => r.map((c) => c.trim())).filter((r) => r.some(Boolean)),
        note: guide.note.trim() || null,
    };
}
