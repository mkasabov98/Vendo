import { StockChangeLine, StockImportSummary } from "../models/admin-products.models";
import { ImportDetails, ImportResult } from "../models/import.models";

// The stock import dialog's texts (EXCEL-TEMPLATES-PLAN.md Phase 5), for a check ("will ...") or a finished
// import (past tense): summary lines, and the table of every change ("60 → 80 (+20)").

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function names(products: { name: string }[], max = 5): string {
    const shown = products.slice(0, max).map((p) => p.name);
    const more = products.length - shown.length;
    return shown.join(", ") + (more > 0 ? ` and ${more} more` : "");
}

export function stockSummaryLines(result: ImportResult<StockImportSummary>): string[] {
    const s = result.summary;
    if (!s) return [];
    const done = !result.dryRun && result.ok;
    const lines: string[] = [];

    if (s.changes === 0) {
        lines.push(s.rows === 0 ? "The file has no rows." : "Nothing to change: both columns are blank, or the stock is already that number.");
    } else {
        const how = [s.added ? `${s.added} by Add / remove` : "", s.set ? `${s.set} by Set stock to` : ""].filter(Boolean).join(", ");
        lines.push(`${plural(s.changes, "variant")} ${done ? "changed" : "will change"}, in ${plural(s.productsAffected, "product")} (${how}).`);
    }
    const untouched = [s.blank ? `${s.blank} left blank` : "", s.unchanged ? `${s.unchanged} already at that stock` : ""].filter(Boolean);
    if (untouched.length && s.changes > 0) lines.push(`Not changed: ${untouched.join(", ")}.`);
    if (!result.ok) return lines; // the problems list says the rest

    if (s.overwritten) lines.push(`${plural(s.overwritten, "variant")} whose stock changed since the export ${done ? "were" : "will be"} overwritten.`);
    if (s.deactivated.length) {
        lines.push(`${plural(s.deactivated.length, "product")} ${done ? "became" : "will become"} inactive (no stock left): ${names(s.deactivated)}.`);
    }
    if (s.inactiveWithStock.length) {
        lines.push(`${plural(s.inactiveWithStock.length, "inactive product")} ${done ? "now have" : "will have"} stock but stay inactive: ${names(s.inactiveWithStock)}. Activate them from the list.`);
    }
    if (s.zeroedInCarts.variants) {
        lines.push(`${plural(s.zeroedInCarts.variants, "variant")} going to 0 ${s.zeroedInCarts.variants === 1 ? "is" : "are"} in ${plural(s.zeroedInCarts.carts, "cart")}.`);
    }
    return lines;
}

// "60 → 80 (+20)", "60 → 55 (-5)", "60 → 20 (set)"
export function describeChange(line: Pick<StockChangeLine, "mode" | "from" | "to">): string {
    if (line.mode === "set") return `${line.from} → ${line.to} (set)`;
    const diff = line.to - line.from;
    return `${line.from} → ${line.to} (${diff >= 0 ? "+" : ""}${diff})`;
}

export function stockChangeTable(result: ImportResult<StockImportSummary>): ImportDetails | null {
    const s = result.summary;
    if (!s?.lines?.length || !result.ok) return null;
    const done = !result.dryRun;
    return {
        title: done ? "Changes made" : "Changes to make (check them before you press Import)",
        headers: ["Row", "SKU", "Product", "Stock"],
        rows: s.lines.map((l) => [String(l.row), l.sku ?? "—", l.variant ? `${l.product} (${l.variant})` : l.product, describeChange(l)]),
        note: s.linesTruncated ? `Only the first ${s.lines.length} of ${s.changes} changes are listed.` : undefined,
    };
}
