import { z } from "zod";

// Size guide (PRODUCT-VARIANTS-PLAN-PART2.md Phase 3): a table, not HTML, shown from the product page's
// "Size guide" link. One per category, optionally replaced by a product's own.
//   { "unit": "cm", "columns": ["Size", "Chest", "Waist"], "rows": [["S", "88–94", "74–80"]], "note": "…" }
// unit: the measurements' unit (shown in the heading); null for tables that mix units (shoe conversions).
export const SIZE_GUIDE_LIMITS = { maxColumns: 12, maxRows: 30, maxCell: 30, maxNote: 500 } as const;

const cell = z.string().trim().max(SIZE_GUIDE_LIMITS.maxCell, `at most ${SIZE_GUIDE_LIMITS.maxCell} characters`);

export const sizeGuideSchema = z
    .strictObject({
        unit: z.enum(["cm", "in"]).nullable(),
        columns: z.array(cell.min(1, "every column needs a heading")).min(1).max(SIZE_GUIDE_LIMITS.maxColumns),
        rows: z.array(z.array(cell)).min(1, "needs at least one row").max(SIZE_GUIDE_LIMITS.maxRows),
        note: z.string().trim().max(SIZE_GUIDE_LIMITS.maxNote).nullable().optional(),
    })
    .superRefine((guide, ctx) => {
        guide.rows.forEach((row, i) => {
            if (row.length !== guide.columns.length) ctx.addIssue({ code: "custom", path: ["rows", i], message: `must have ${guide.columns.length} cells (one per column)` });
            else if (row.every((c) => !c)) ctx.addIssue({ code: "custom", path: ["rows", i], message: "is empty" });
        });
    });

export type SizeGuide = z.infer<typeof sizeGuideSchema>;

// PUT /app/admin/categories/:id/size-guide — null removes the guide
export const categorySizeGuideSchema = z.strictObject({ sizeGuide: sizeGuideSchema.nullable() });
