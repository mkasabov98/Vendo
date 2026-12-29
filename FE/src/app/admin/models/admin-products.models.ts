import { SizeGuide } from "../../shared/models/size-guide.models";
export interface AdminProduct {
    id: number;
    name: string;
    description: string;
    supplyPrice: number;
    margin: number;
    finalPrice: number; // with options: the lowest variant price
    maxPrice?: number | string | null;
    hasOptions?: boolean;
    variantCount?: number; // list only
    soldOutVariantCount?: number | string; // list only: active variants with stock 0
    imageUrl: string;
    stock: number; // with options: the total of the variants
    starReview: number | null;
    reviewsCount: number;
    isActive: boolean;
    createdAt: string;
    updatedAt: string;
    productCategoryId: number;
    ProductCategory: { id: number; categoryName: string; isActive: boolean };
}

export interface AdminProductsParams {
    pageNumber?: number;
    itemsPerPage?: number;
    searchString?: string;
    categories?: string;
    sortBy?: string;
    sortDir?: "asc" | "desc";
    status?: "all" | "active" | "inactive";
    // lowvariants / soldoutvariants: products with a variant that is low (0 < stock < 10) / sold out (PART2 Phase 4)
    stockFilter?: "all" | "instock" | "lowstock" | "outofstock" | "lowvariants" | "soldoutvariants";
}

export interface AdminProductsResponse {
    data: AdminProduct[];
    meta: {
        totalItems: number;
        pageNumber: number;
        itemsPerPage: number;
        totalPages: number;
    };
}

// ── Options and variants (GET /admin/products/:id, and the save responses) ──────────────────────

export type OptionDisplayType = "buttons" | "swatch" | "dropdown";

export interface AdminOptionValue {
    id: number;
    value: string;
    swatchHex: string | null;
    imageUrl: string | null;
    position: number;
}

export interface AdminOption {
    id: number;
    name: string;
    displayType: OptionDisplayType;
    position: number;
    values: AdminOptionValue[];
}

export interface AdminVariant {
    id: number;
    sku: string | null;
    price: number;
    stock: number;
    imageUrl: string; // resolved
    ownImageUrl: string | null; // the variant's own image (override)
    label: string | null;
    optionValueIds: number[];
    isActive: boolean;
    isDefault: boolean;
    supplyPrice: number | null; // null = the product's
    margin: number | null;
}

export interface AdminProductDocument extends AdminProduct {
    sizeGuide: SizeGuide | null; // the product's own guide (null = its category's)
    options: AdminOption[];
    variants: AdminVariant[]; // archived ones are not included
}

// Body of POST /admin/products/create and PATCH /admin/products/update/:id
export interface ProductSavePayload {
    name: string;
    description: string;
    productCategoryId: number;
    supplyPrice: number;
    margin: number;
    imageUrl: string;
    isActive: boolean;
    sizeGuide: SizeGuide | null; // own size guide; null = the category's
    options: {
        id?: number;
        name: string;
        displayType: OptionDisplayType;
        values: { id?: number; value: string; swatchHex: string | null; imageUrl: string | null }[];
    }[];
    variants: {
        id?: number;
        values: Record<string, string>; // option name -> value
        sku: string | null;
        supplyPrice: number | null;
        margin: number | null;
        stock: number;
        stockBefore?: number; // the stock the form loaded (409 STOCK_CHANGED if it changed meanwhile)
        imageUrl: string | null;
        isActive: boolean;
    }[];
}

// 409 STOCK_CHANGED: orders came in while the form was open
export interface StockChangedConflict {
    code: "STOCK_CHANGED";
    message: string;
    variants: { id: number; values: Record<string, string>; stockBefore: number; stock: number }[];
}

export interface BulkUpdateResult {
    updated: number;
    skipped: { id: number; reason: "has_options" }[];
}

// The stock sheet import (EXCEL-TEMPLATES-PLAN.md Phase 5): ImportResult<StockImportSummary>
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
    rows: number;
    changes: number;
    added: number; // by Add / remove
    set: number; // by Set stock to
    unchanged: number;
    blank: number;
    productsAffected: number;
    overwritten: number;
    deactivated: { id: number; name: string }[];
    inactiveWithStock: { id: number; name: string }[];
    zeroedInCarts: { variants: number; carts: number };
    lines: StockChangeLine[]; // every change (at most 1000)
    linesTruncated: boolean;
}

// Products from the Excel template (EXCEL-TEMPLATES-PLAN.md Phase 7): ImportResult<ProductsImportSummary>
export interface ProductImportLine {
    rows: string; // "2–5"
    key: string;
    name: string;
    category: string;
    variants: number;
    stock: number;
    price: string; // "15.00" or "15.00–18.00"
    active: boolean;
}

export interface ProductsImportSummary {
    rows: number;
    products: number; // check: to create; import: created
    variants: number;
    totalStock: number;
    inactive: number;
    skippedExisting: number;
    created: { id: number; name: string }[];
    lines: ProductImportLine[];
}
