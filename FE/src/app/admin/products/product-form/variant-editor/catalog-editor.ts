// The options and variants of a product while the admin edits them (PRODUCT-VARIANTS-PLAN-PART1.md Phase 7).
// Plain TypeScript, no Angular: tested in catalog-editor.spec.ts, rendered by VariantEditorComponent.
//
// Every value gets a local id (uid) that never changes while the form is open. A variant row is keyed by
// the uids of its values, so renaming "Blue" to "Navy" keeps the row's stock, SKU and prices. The backend
// matches variants by combination, and values by id (a renamed value keeps its id).

import { AdminProductDocument, OptionDisplayType, ProductSavePayload } from "../../../models/admin-products.models";

export const LIMITS = { maxOptions: 3, maxValuesPerOption: 30, maxVariants: 100, maxNameLength: 50 };
export const MAX_PRICE = 99999999.99;
const SKU_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

export interface EditValue {
    uid: number;
    id?: number; // saved value
    value: string;
    swatchHex: string | null;
    imageUrl: string | null;
}

export interface EditOption {
    uid: number;
    id?: number;
    name: string;
    displayType: OptionDisplayType;
    displayTypeTouched: boolean; // chosen by the admin: no automatic suggestion any more
    values: EditValue[];
}

export interface EditVariant {
    key: string; // sorted value uids, e.g. "3-7"
    id?: number; // saved variant
    include: boolean; // unticked: this combination is not sold (removed on save)
    sku: string;
    supplyPrice: number | null; // null = the product's
    margin: number | null;
    stock: number;
    stockBefore?: number; // the stock loaded from the server
    imageUrl: string; // own image ("" = colour / product image)
    isActive: boolean;
    selected: boolean; // for the bulk actions
}

const nameKey = (text: string) => text.trim().replace(/\s+/g, " ").toLocaleLowerCase("en");
const keyOf = (uids: number[]) => [...uids].sort((a, b) => a - b).join("-");

// finalPrice = supply × (1 + margin / 100), half-up to the cent (same integer maths as the backend)
export function finalPrice(supplyPrice: number, margin: number): number {
    const scaled = Math.round(supplyPrice * 100) * (10000 + Math.round(margin * 100));
    return Math.floor((scaled + 5000) / 10000) / 100;
}

// Display type for a new option while the admin has not chosen one: colours as swatches; many or long
// values as a dropdown; otherwise buttons.
export function suggestDisplayType(name: string, values: string[]): OptionDisplayType {
    if (/^(colou?r|colours?|colors?)$/i.test(name.trim())) return "swatch";
    if (values.length > 8 || values.some((v) => v.trim().length > 8)) return "dropdown";
    return "buttons";
}

// A starting swatch colour for common colour names (the admin can change it); grey otherwise
const COLOUR_NAMES: Record<string, string> = {
    black: "#1f1f1f", white: "#f5f5f5", grey: "#9e9e9e", gray: "#9e9e9e", silver: "#c0c0c0", charcoal: "#36454f",
    red: "#c0392b", burgundy: "#7a1f32", maroon: "#800000", pink: "#f2b8c6", orange: "#e67e22", yellow: "#f2c230",
    gold: "#d4af37", beige: "#d9c7a7", cream: "#f3ead3", brown: "#7b4a2a", tan: "#c9a27e", khaki: "#b5a26a",
    green: "#27ae60", olive: "#6b6b3a", sage: "#9caf88", mint: "#a8e6cf", teal: "#008080", blue: "#2e86c1",
    navy: "#1f2a44", "light blue": "#b4d4ee", "sky blue": "#8cc4e8", purple: "#8e44ad", lilac: "#c8a2c8",
};
export function swatchFor(value: string): string {
    return COLOUR_NAMES[nameKey(value)] ?? "#9e9e9e";
}

// Short SKU part: "42" -> "42", "Heather Grey" -> "HG", "Red" -> "RED", "Black" -> "BLC"
export function skuCode(text: string): string {
    const clean = text.replace(/\(.*\)/, "").trim();
    if (/^\d/.test(clean)) return clean.replace(/[^0-9-]/g, "").slice(0, 8);
    const words = clean.split(/[\s/]+/).filter(Boolean);
    if (words.length > 1) return words.map((w) => w[0]).join("").toUpperCase().replace(/[^A-Z0-9]/g, "");
    const letters = clean.replace(/[^A-Za-z0-9]/g, "");
    if (letters.length <= 3) return letters.toUpperCase();
    return (letters[0] + letters.slice(1).replace(/[aeiou]/gi, "")).slice(0, 3).toUpperCase();
}

export class CatalogEditor {
    options: EditOption[] = [];
    rows: EditVariant[] = [];
    private nextUid = 1;

    // From the server's product; copy = a new product with the same options (no ids, no SKUs, no stock history)
    static fromProduct(product: AdminProductDocument, copy = false): CatalogEditor {
        const editor = new CatalogEditor();
        const uidOfValue = new Map<number, number>();
        editor.options = product.options.map((o) => ({
            uid: editor.nextUid++,
            id: copy ? undefined : o.id,
            name: o.name,
            displayType: o.displayType,
            displayTypeTouched: true,
            values: o.values.map((v) => {
                const uid = editor.nextUid++;
                uidOfValue.set(v.id, uid);
                return { uid, id: copy ? undefined : v.id, value: v.value, swatchHex: v.swatchHex, imageUrl: v.imageUrl };
            }),
        }));
        const saved = new Map(
            product.variants.map((v) => [keyOf(v.optionValueIds.map((id) => uidOfValue.get(id)!).filter((x) => x !== undefined)), v]),
        );
        editor.regenerate();
        for (const row of editor.rows) {
            const v = saved.get(row.key);
            if (!v) {
                row.include = false; // a combination the product does not sell
                continue;
            }
            Object.assign(row, {
                id: copy ? undefined : v.id,
                sku: copy ? "" : (v.sku ?? ""),
                supplyPrice: v.supplyPrice,
                margin: v.margin,
                stock: v.stock,
                stockBefore: copy ? undefined : v.stock,
                imageUrl: v.ownImageUrl ?? "",
                isActive: v.isActive,
            });
        }
        return editor;
    }

    get hasOptions(): boolean {
        return this.options.length > 0;
    }

    get includedRows(): EditVariant[] {
        return this.rows.filter((r) => r.include);
    }

    // ── Options and values ─────────────────────────────────────────────────────────────────────

    addOption(name = ""): EditOption {
        const option: EditOption = { uid: this.nextUid++, name, displayType: "buttons", displayTypeTouched: false, values: [] };
        this.options.push(option);
        return option;
    }

    removeOption(uid: number): void {
        this.options = this.options.filter((o) => o.uid !== uid);
        this.regenerate();
    }

    renameOption(option: EditOption, name: string): void {
        option.name = name;
        this.autoDisplayType(option);
    }

    setDisplayType(option: EditOption, type: OptionDisplayType): void {
        option.displayType = type;
        option.displayTypeTouched = true;
    }

    // Adds values typed as "S, M, L"; ignores blanks and values the option already has. Returns how many were added.
    addValues(option: EditOption, text: string): number {
        let added = 0;
        for (const raw of text.split(",")) {
            const value = raw.trim().replace(/\s+/g, " ");
            if (!value || option.values.some((v) => nameKey(v.value) === nameKey(value))) continue;
            option.values.push({ uid: this.nextUid++, value, swatchHex: swatchFor(value), imageUrl: null });
            added++;
        }
        this.autoDisplayType(option);
        this.regenerate();
        return added;
    }

    removeValue(option: EditOption, uid: number): void {
        option.values = option.values.filter((v) => v.uid !== uid);
        this.regenerate();
    }

    private autoDisplayType(option: EditOption): void {
        if (option.displayTypeTouched) return;
        option.displayType = suggestDisplayType(
            option.name,
            option.values.map((v) => v.value),
        );
    }

    // ── Variant rows ───────────────────────────────────────────────────────────────────────────

    // One row per combination of the options' values. Rows that already exist (same uids) keep their data;
    // rows of combinations that no longer exist are dropped. Options without values are ignored until they
    // get one (so adding an option does not wipe the grid).
    regenerate(): void {
        const withValues = this.options.filter((o) => o.values.length > 0);
        const combos = withValues.reduce<number[][]>((acc, o) => acc.flatMap((c) => o.values.map((v) => [...c, v.uid])), [[]]);
        const existing = new Map(this.rows.map((r) => [r.key, r]));
        this.rows = combos.map((uids) => {
            const key = keyOf(uids);
            return existing.get(key) ?? { key, include: true, sku: "", supplyPrice: null, margin: null, stock: 0, imageUrl: "", isActive: true, selected: false };
        });
    }

    private valuesOf(row: EditVariant): { option: EditOption; value: EditValue }[] {
        const uids = new Set(row.key.split("-").map(Number));
        return this.options.flatMap((option) => option.values.filter((v) => uids.has(v.uid)).map((value) => ({ option, value })));
    }

    label(row: EditVariant): string {
        return this.valuesOf(row)
            .map((x) => x.value.value)
            .join(" / ");
    }

    // ── Bulk actions on the selected rows ──────────────────────────────────────────────────────

    get selectedRows(): EditVariant[] {
        return this.rows.filter((r) => r.selected && r.include);
    }

    selectAll(selected: boolean): void {
        for (const r of this.rows) r.selected = selected && r.include;
    }

    // Selects the rows that have this value (e.g. every "XXL")
    selectWithValue(valueUid: number): void {
        for (const r of this.rows) r.selected = r.include && r.key.split("-").map(Number).includes(valueUid);
    }

    setStock(stock: number): void {
        for (const r of this.selectedRows) r.stock = stock;
    }

    addStock(amount: number): void {
        for (const r of this.selectedRows) r.stock = Math.max(0, r.stock + amount);
    }

    setSupplyPrice(price: number | null): void {
        for (const r of this.selectedRows) r.supplyPrice = price;
    }

    setMargin(margin: number | null): void {
        for (const r of this.selectedRows) r.margin = margin;
    }

    setActive(active: boolean): void {
        for (const r of this.selectedRows) r.isActive = active;
    }

    // Fills empty SKUs: product code + value codes, e.g. "CCS-RED-M" (made unique with -2, -3 ...)
    generateSkus(productName: string): number {
        const product = productName.split(/\s+/).filter(Boolean).map((w) => w[0]).join("").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 4) || "SKU";
        const used = new Set(this.includedRows.map((r) => r.sku.toLowerCase()).filter(Boolean));
        let filled = 0;
        for (const row of this.includedRows.filter((r) => !r.sku)) {
            const base = [product, ...this.valuesOf(row).map((x) => skuCode(x.value.value))].filter(Boolean).join("-").slice(0, 60);
            let sku = base;
            for (let n = 2; used.has(sku.toLowerCase()); n++) sku = `${base}-${n}`;
            used.add(sku.toLowerCase());
            row.sku = sku;
            filled++;
        }
        return filled;
    }

    price(row: EditVariant, defaults: { supplyPrice: number | null; margin: number | null }): number | null {
        const supply = row.supplyPrice ?? defaults.supplyPrice;
        const margin = row.margin ?? defaults.margin;
        return supply === null || margin === null ? null : finalPrice(supply, margin);
    }

    // Stock the storefront will sell: included, active variants
    get totalStock(): number {
        return this.includedRows.filter((r) => r.isActive).reduce((sum, r) => sum + (r.stock || 0), 0);
    }

    // ── Validation and the request ─────────────────────────────────────────────────────────────

    problems(defaults: { supplyPrice: number | null; margin: number | null }): string[] {
        const problems: string[] = [];
        if (this.options.length > LIMITS.maxOptions) problems.push(`At most ${LIMITS.maxOptions} options.`);
        const names = new Set<string>();
        for (const o of this.options) {
            const name = o.name.trim();
            if (!name) problems.push("Every option needs a name.");
            else if (name.length > LIMITS.maxNameLength) problems.push(`"${name.slice(0, 20)}…" is too long (max ${LIMITS.maxNameLength}).`);
            else if (names.has(nameKey(name))) problems.push(`The option "${name}" is used twice.`);
            names.add(nameKey(name));
            if (o.values.length === 0) problems.push(`${name || "An option"} needs at least one value.`);
            if (o.values.length > LIMITS.maxValuesPerOption) problems.push(`${name}: at most ${LIMITS.maxValuesPerOption} values.`);
            if (o.values.some((v) => v.value.length > LIMITS.maxNameLength)) problems.push(`${name}: values are at most ${LIMITS.maxNameLength} characters.`);
            if (o.displayType === "swatch" && o.values.some((v) => v.swatchHex && !/^#[0-9a-fA-F]{6}$/.test(v.swatchHex))) problems.push(`${name}: invalid colour.`);
        }
        const included = this.includedRows;
        if (this.hasOptions && included.length === 0) problems.push("Tick at least one combination.");
        if (included.length > LIMITS.maxVariants) problems.push(`At most ${LIMITS.maxVariants} variants (now ${included.length}): untick combinations or remove values.`);

        const skus = new Set<string>();
        for (const r of included) {
            const label = this.label(r) || "The product";
            const sku = r.sku.trim();
            if (sku && !SKU_PATTERN.test(sku)) problems.push(`${label}: the SKU may only contain letters, digits, ".", "_" and "-".`);
            if (sku && skus.has(sku.toLowerCase())) problems.push(`The SKU ${sku} is used twice.`);
            if (sku) skus.add(sku.toLowerCase());
            if (!Number.isInteger(r.stock) || r.stock < 0) problems.push(`${label}: stock must be 0 or more.`);
            if (r.supplyPrice !== null && r.supplyPrice < 0.01) problems.push(`${label}: supply price must be at least $0.01.`);
            if (r.margin !== null && r.margin < 0) problems.push(`${label}: margin cannot be negative.`);
            const price = this.price(r, defaults);
            if (price !== null && price > MAX_PRICE) problems.push(`${label}: the price would be above $99,999,999.99.`);
        }
        return [...new Set(problems)];
    }

    payloadOptions(): ProductSavePayload["options"] {
        return this.options.map((o) => ({
            ...(o.id !== undefined && { id: o.id }),
            name: o.name.trim(),
            displayType: o.displayType,
            values: o.values.map((v) => ({
                ...(v.id !== undefined && { id: v.id }),
                value: v.value.trim(),
                swatchHex: o.displayType === "swatch" ? v.swatchHex : null,
                imageUrl: v.imageUrl?.trim() || null,
            })),
        }));
    }

    payloadVariants(): ProductSavePayload["variants"] {
        return this.includedRows.map((r) => ({
            ...(r.id !== undefined && { id: r.id }),
            values: Object.fromEntries(this.valuesOf(r).map((x) => [x.option.name.trim(), x.value.value.trim()])),
            sku: r.sku.trim() || null,
            supplyPrice: r.supplyPrice,
            margin: r.margin,
            stock: r.stock,
            ...(r.stockBefore !== undefined && { stockBefore: r.stockBefore }),
            imageUrl: r.imageUrl.trim() || null,
            isActive: r.isActive,
        }));
    }

    // Included rows whose stock goes from > 0 to 0 (for the "in N carts" warning)
    rowsSetToZero(): EditVariant[] {
        return this.includedRows.filter((r) => r.id !== undefined && (r.stockBefore ?? 0) > 0 && r.stock === 0);
    }

    // After a 409 STOCK_CHANGED: take the current stock as the new starting point. With `useCurrent` the
    // admin's edits are replaced by the current stock; otherwise the admin's values are kept.
    applyCurrentStock(changes: { id: number; stock: number }[], useCurrent: boolean): void {
        for (const c of changes) {
            const row = this.rows.find((r) => r.id === c.id);
            if (!row) continue;
            row.stockBefore = c.stock;
            if (useCurrent) row.stock = c.stock;
        }
    }
}
