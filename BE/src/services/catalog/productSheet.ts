import { ColumnDef } from "../../lib/excel/columns";

// The column layout of the products sheet (EXCEL-TEMPLATES-PLAN.md, Phases 4 and 7): one row per variant,
// a product without options has one row. The catalog export (Phase 4) writes it, with read-only ID and info
// columns around it; the bulk-create template (Phase 7) uses the same columns, so an exported catalog can
// later be edited and imported again without a second format.

export const MAX_OPTIONS_IN_SHEET = 3; // CATALOG_LIMITS.maxOptions

export interface SheetVariantRow {
    productId: number;
    variantId: number;
    name: string;
    description: string;
    category: string;
    supplyPrice: number; // the product's (default for its variants)
    margin: number;
    imageUrl: string | null;
    productActive: boolean;
    options: { name: string; value: string }[]; // in option order; [] for a product without options
    sku: string | null;
    stock: number;
    variantSupplyPrice: number | null; // null = the product's
    variantMargin: number | null;
    variantImageUrl: string | null;
    variantActive: boolean;
    finalPrice: number;
    rating: number | null;
    reviews: number;
    createdAt: Date;
    updatedAt: Date;
}

const optionColumns = (n: number): ColumnDef<SheetVariantRow>[] => [
    { key: `option${n}`, header: `Option ${n}`, kind: "text", width: 12, get: (r) => r.options[n - 1]?.name },
    { key: `value${n}`, header: `Value ${n}`, kind: "text", width: 12, get: (r) => r.options[n - 1]?.value },
];

// The editable columns: the product, then the variant. Product-level cells are repeated on every row of
// the product in the export (so the sheet can be sorted and filtered); the template only needs them on a
// product's first row.
export const PRODUCT_SHEET_COLUMNS: ColumnDef<SheetVariantRow>[] = [
    // Rows with the same key are one product. The export uses the product ID.
    { key: "productKey", header: "Product key", kind: "text", width: 12, get: (r) => String(r.productId) },
    { key: "name", header: "Name", kind: "text", width: 30 },
    { key: "description", header: "Description", kind: "text", width: 40 },
    { key: "category", header: "Category", kind: "text", width: 18 },
    { key: "supplyPrice", header: "Supply price", kind: "money" },
    { key: "margin", header: "Margin %", kind: "percent" },
    { key: "imageUrl", header: "Image URL", kind: "text", width: 30 },
    { key: "productActive", header: "Active", kind: "bool" },
    ...Array.from({ length: MAX_OPTIONS_IN_SHEET }, (_, i) => optionColumns(i + 1)).flat(),
    { key: "sku", header: "SKU", kind: "text", width: 14 },
    { key: "stock", header: "Stock", kind: "int" },
    // Blank = the product's value
    { key: "variantSupplyPrice", header: "Variant supply price", kind: "money" },
    { key: "variantMargin", header: "Variant margin %", kind: "percent" },
    { key: "variantImageUrl", header: "Variant image URL", kind: "text", width: 24 },
    { key: "variantActive", header: "Variant active", kind: "bool" },
];

// The catalog export: IDs first, then the sheet columns, then read-only information.
export const CATALOG_EXPORT_COLUMNS: ColumnDef<SheetVariantRow>[] = [
    { key: "productId", header: "Product ID", kind: "int" },
    { key: "variantId", header: "Variant ID", kind: "int" },
    ...PRODUCT_SHEET_COLUMNS,
    { key: "finalPrice", header: "Final price", kind: "money" },
    { key: "rating", header: "Rating", kind: "decimal", width: 8 },
    { key: "reviews", header: "Reviews", kind: "int" },
    { key: "createdAt", header: "Created (UTC)", kind: "date" },
    { key: "updatedAt", header: "Updated (UTC)", kind: "date" },
];
