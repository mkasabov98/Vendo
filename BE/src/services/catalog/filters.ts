import { QueryTypes } from "sequelize";
import sequelize from "../../config/database";
import { CategoryOptionTemplate } from "../../models/categoryOptionTemplate.model";
import { CategoryOptionTemplateValue } from "../../models/categoryOptionTemplateValue.model";
import type { OptionDisplayType } from "../../models/productOption.model";
import { CATALOG_LIMITS, nameKey, optionKey } from "./pricing";

// Storefront filters by option value (PRODUCT-VARIANTS-PLAN-PART2.md Phase 2).
//
// A selection is { "Size": ["M", "L"], "Color": ["Red"] }: OR within an option, AND across options, on the
// SAME variant — "Size M + Color Red" matches products with an in-stock Red / M variant, not products with
// some M and some Red. Only what can be bought counts: active products in active categories, active and
// not archived variants with stock > 0, options and values that are not archived.
// Option names and values are compared case-insensitively, option names with optionKey ("Colour" = "Color").

export type OptionSelection = Record<string, string[]>;

export interface FilterValue {
    value: string;
    swatchHex: string | null;
    count: number; // products that match with this value added to the other options' selection
}

export interface FilterOption {
    name: string;
    displayType: OptionDisplayType;
    values: FilterValue[];
}

// ── Parsing ──────────────────────────────────────────────────────────────────────────────────────

// The `options` query parameter: JSON { name: [values] }. Returns null when it is not valid.
// Empty lists and blank values are dropped; names / values are limited like the catalogue's.
export function parseOptionSelection(raw: unknown): OptionSelection | null {
    if (raw === undefined || raw === "") return {};
    if (typeof raw !== "string" || raw.length > 4000) return null;
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return null;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const entries = Object.entries(parsed as Record<string, unknown>);
    if (entries.length > CATALOG_LIMITS.maxOptions) return null;
    const selection: OptionSelection = {};
    for (const [name, values] of entries) {
        if (!name.trim() || name.length > CATALOG_LIMITS.maxNameLength) return null;
        if (!Array.isArray(values) || values.length > CATALOG_LIMITS.maxValuesPerOption) return null;
        if (!values.every((v) => typeof v === "string" && v.length <= CATALOG_LIMITS.maxNameLength)) return null;
        const clean = [...new Set((values as string[]).map((v) => v.trim()).filter(Boolean))];
        if (clean.length) selection[name.trim()] = clean;
    }
    return selection;
}

// ── SQL pieces ───────────────────────────────────────────────────────────────────────────────────

const q = (value: string) => sequelize.escape(value);

// Every stored spelling that has this option key, lower-cased: "color" -> color, colour, colours, colors
function nameSpellings(key: string): string[] {
    const all = new Set([key, ...["color", "colour", "colours", "colors"].filter((n) => optionKey(n) === key)]);
    return [...all];
}

// Conditions on a variant row `v`: it has a value of each selected option (one EXISTS per option)
function variantHasSelection(selection: OptionSelection, v: string): string {
    return Object.entries(selection)
        .map(
            ([name, values], i) => `EXISTS (
                SELECT 1 FROM ProductVariantValues pvv${i}
                JOIN ProductOptionValues ov${i} ON ov${i}.id = pvv${i}.optionValueId AND ov${i}.archivedAt IS NULL
                JOIN ProductOptions o${i} ON o${i}.id = ov${i}.optionId AND o${i}.archivedAt IS NULL
                WHERE pvv${i}.variantId = ${v}.id
                  AND LOWER(o${i}.name) IN (${nameSpellings(optionKey(name)).map(q).join(", ")})
                  AND LOWER(ov${i}.value) IN (${values.map((x) => q(nameKey(x))).join(", ")}))`,
        )
        .map((sql) => `AND ${sql}`)
        .join("\n");
}

const SELLABLE_VARIANT = (v: string) => `${v}.isActive = 1 AND ${v}.archivedAt IS NULL AND ${v}.stock > 0`;

// For GET /app/products: the product has a sellable variant with the selection. Refers to `Product`.`id`
// (the alias Sequelize gives the listing's table). Empty selection: no condition.
export function productMatchesSql(selection: OptionSelection): string | null {
    if (Object.keys(selection).length === 0) return null;
    return `EXISTS (SELECT 1 FROM ProductVariants fv WHERE fv.productId = \`Product\`.\`id\` AND ${SELLABLE_VARIANT("fv")}
        ${variantHasSelection(selection, "fv")})`;
}

// The only matching variant's id (for the card's ?variant= link), NULL when none or several match
export function matchingVariantSql(selection: OptionSelection): string {
    return `(SELECT IF(COUNT(*) = 1, MIN(mv.id), NULL) FROM ProductVariants mv WHERE mv.productId = \`Product\`.\`id\` AND ${SELLABLE_VARIANT("mv")}
        ${variantHasSelection(selection, "mv")})`;
}

// ── The filter lists ─────────────────────────────────────────────────────────────────────────────

interface Row {
    nameKey: string;
    valueKey: string;
    name: string;
    displayType: OptionDisplayType;
    value: string;
    swatchHex: string | null;
    products: number | string;
}

// Per option / value: the number of products with a sellable variant that has the value AND the `others`
// selection. Grouped by lower-cased name and value (so "red" and "Red" are one value).
async function countValues(categories: number[], searchString: string | null, others: OptionSelection): Promise<Row[]> {
    const search = searchString ? `AND (p.name LIKE ${q(`%${searchString}%`)} OR p.description LIKE ${q(`%${searchString}%`)})` : "";
    return sequelize.query<Row>(
        `SELECT LOWER(o.name) AS nameKey, LOWER(ov.value) AS valueKey,
                MIN(o.name) AS name, MIN(o.displayType) AS displayType, MIN(ov.value) AS value, MIN(ov.swatchHex) AS swatchHex,
                COUNT(DISTINCT p.id) AS products
         FROM Products p
         JOIN ProductCategories c ON c.id = p.productCategoryId AND c.isActive = 1
         JOIN ProductVariants v ON v.productId = p.id AND ${SELLABLE_VARIANT("v")}
         JOIN ProductVariantValues pvv ON pvv.variantId = v.id
         JOIN ProductOptionValues ov ON ov.id = pvv.optionValueId AND ov.archivedAt IS NULL
         JOIN ProductOptions o ON o.id = ov.optionId AND o.archivedAt IS NULL
         WHERE p.isActive = 1 AND p.productCategoryId IN (${categories.map(Number).join(", ")}) ${search}
           ${variantHasSelection(others, "v")}
         GROUP BY LOWER(o.name), LOWER(ov.value)`,
        { type: QueryTypes.SELECT },
    );
}

// GET /app/products/filters: the options of the selected categories with their in-stock values.
//   values: every value in stock in the categories (and search), so the list does not change while the
//           customer picks values; count: products that match with this value added to the selection of the
//           OTHER options (0 = picking it would show nothing; the storefront greys it out).
//   Spelling, order and display type come from the categories' templates where they have the option /
//   value; other options sort by name, other values alphabetically after the template's.
// No categories: no filters (across all categories the lists get long and mixed).
export async function loadOptionFilters(categories: number[], searchString: string | null, selection: OptionSelection): Promise<FilterOption[]> {
    if (categories.length === 0) return [];
    const selectedKey = new Map(Object.entries(selection).map(([name, values]) => [optionKey(name), values]));

    const base = await countValues(categories, searchString, {});
    // Counts of an option = products matching the other options' selection: one query per selected option,
    // one for the options without a selection (all selections apply)
    const countsFor = new Map<string, Map<string, number>>(); // option key -> value key -> count
    const tally = (rows: Row[], keep: (key: string) => boolean) => {
        for (const r of rows) {
            const key = optionKey(r.nameKey);
            if (!keep(key)) continue;
            const m = countsFor.get(key) ?? new Map<string, number>();
            m.set(r.valueKey, (m.get(r.valueKey) ?? 0) + Number(r.products));
            countsFor.set(key, m);
        }
    };
    if (selectedKey.size === 0) {
        tally(base, () => true);
    } else {
        const without = (key: string) => Object.fromEntries(Object.entries(selection).filter(([name]) => optionKey(name) !== key));
        tally(await countValues(categories, searchString, selection), (key) => !selectedKey.has(key));
        for (const key of selectedKey.keys()) {
            tally(await countValues(categories, searchString, without(key)), (k) => k === key);
        }
    }

    const templates = await CategoryOptionTemplate.findAll({
        where: { categoryId: categories },
        include: [{ model: CategoryOptionTemplateValue, as: "values" }],
    });
    const tplOption = new Map<string, { name: string; displayType: OptionDisplayType; position: number; values: Map<string, { value: string; swatchHex: string | null; rank: number }> }>();
    for (const t of templates) {
        const key = optionKey(t.name);
        const entry = tplOption.get(key) ?? { name: t.name, displayType: t.displayType, position: t.position, values: new Map() };
        entry.position = Math.min(entry.position, t.position);
        for (const v of [...(t.values ?? [])].sort((a, b) => a.position - b.position)) {
            if (!entry.values.has(nameKey(v.value))) entry.values.set(nameKey(v.value), { value: v.value, swatchHex: v.swatchHex, rank: entry.values.size });
        }
        tplOption.set(key, entry);
    }

    // Group the base rows by option key (Colour and Color together)
    const groups = new Map<string, Row[]>();
    for (const r of base) groups.set(optionKey(r.nameKey), [...(groups.get(optionKey(r.nameKey)) ?? []), r]);

    const result = [...groups.entries()].map(([key, rows]) => {
        const tpl = tplOption.get(key);
        const byValue = new Map<string, Row>();
        for (const r of rows) if (!byValue.has(r.valueKey)) byValue.set(r.valueKey, r);
        const values = [...byValue.entries()].map(([valueKey, r]) => {
            const tv = tpl?.values.get(valueKey);
            return {
                value: tv?.value ?? r.value,
                swatchHex: tv?.swatchHex ?? r.swatchHex ?? null,
                count: countsFor.get(key)?.get(valueKey) ?? 0,
                rank: tv?.rank ?? Number.MAX_SAFE_INTEGER,
            };
        });
        values.sort((a, b) => a.rank - b.rank || a.value.localeCompare(b.value, "en", { numeric: true }));
        return {
            name: tpl?.name ?? rows[0].name,
            displayType: tpl?.displayType ?? mostCommon(rows.map((r) => r.displayType)),
            values: values.map((v) => ({ value: v.value, swatchHex: v.swatchHex, count: v.count })),
            position: tpl?.position ?? Number.MAX_SAFE_INTEGER,
        };
    });
    result.sort((a, b) => a.position - b.position || a.name.localeCompare(b.name, "en"));
    return result.map((o) => ({ name: o.name, displayType: o.displayType, values: o.values }));
}

function mostCommon<T>(items: T[]): T {
    const counts = new Map<T, number>();
    for (const x of items) counts.set(x, (counts.get(x) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
}
