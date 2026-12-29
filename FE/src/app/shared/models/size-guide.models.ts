// Size guide (PRODUCT-VARIANTS-PLAN-PART2.md Phase 3): a table shown from the product page's "Size guide" link.
// One per category, optionally replaced by a product's own. Same shape as the backend (sizeGuide.schemas.ts).
export interface SizeGuide {
    unit: "cm" | "in" | null; // null: the table mixes units (e.g. shoe size conversions)
    columns: string[];
    rows: string[][];
    note?: string | null;
}

export const SIZE_GUIDE_LIMITS = { maxColumns: 12, maxRows: 30, maxCell: 30, maxNote: 500 } as const;
