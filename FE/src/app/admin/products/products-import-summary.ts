import { ProductsImportSummary } from "../models/admin-products.models";
import { ImportDetails, ImportResult } from "../models/import.models";

// The texts of the "Import products from Excel" dialog (EXCEL-TEMPLATES-PLAN.md Phase 7), for a check
// ("will ...") or a finished import (past tense): summary lines and the table of products.
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function productsSummaryLines(result: ImportResult<ProductsImportSummary>): string[] {
    const s = result.summary;
    if (!s) return [];
    if (s.rows === 0) return ["The Products sheet has no rows."];
    const done = !result.dryRun && result.ok;
    const lines: string[] = [];
    if (s.products) {
        lines.push(`${plural(s.products, "product")} with ${plural(s.variants, "variant")} and ${s.totalStock} in stock ${done ? "were created" : "will be created"}.`);
        if (s.inactive) lines.push(`${s.inactive === s.products ? (s.products === 1 ? "It is" : "All are") : `${s.inactive} of them ${s.inactive === 1 ? "is" : "are"}`} inactive: activate ${s.inactive === 1 ? "it" : "them"} from the list after a review.`);
    } else {
        lines.push("No product to create.");
    }
    if (s.skippedExisting) lines.push(`${plural(s.skippedExisting, "product")} already ${s.skippedExisting === 1 ? "exists" : "exist"} and ${s.skippedExisting === 1 ? "is" : "are"} skipped.`);
    return lines;
}

export function productsTable(result: ImportResult<ProductsImportSummary>): ImportDetails | null {
    const s = result.summary;
    if (!s?.lines?.length || !result.ok) return null;
    return {
        title: !result.dryRun ? "Products created" : "Products to create (check them before you press Import)",
        headers: ["Rows", "Product", "Category", "Variants", "Stock", "Price", "Status"],
        rows: s.lines.map((l) => [l.rows, l.name, l.category, String(l.variants), String(l.stock), l.price, l.active ? "Active" : "Inactive"]),
    };
}
