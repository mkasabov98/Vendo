// Resolving the customer's choice on the product page: which variant is selected, and which values
// can still be chosen. Pure functions (no Angular), tested in variant-selection.spec.ts.

import { productOption, productVariant } from "../../storefront/models/products.models";

// optionId -> chosen value id
export type Selection = Record<number, number>;

// available: at least one matching variant has stock
// soldOut:   matching variants exist, all with stock 0 (shown crossed out, still selectable)
// unavailable: no variant has this value together with the other chosen values (disabled)
export type ValueState = "available" | "soldOut" | "unavailable";

const hasAll = (variant: productVariant, valueIds: number[]) => valueIds.every((id) => variant.optionValueIds.includes(id));

// The variant for a complete selection, or null while an option is not chosen / the combination does not exist.
// A product without options has exactly one variant, selected from the start.
export function findVariant(options: productOption[], variants: productVariant[], selection: Selection): productVariant | null {
    if (options.length === 0) return variants[0] ?? null;
    if (options.some((o) => selection[o.id] === undefined)) return null;
    const chosen = options.map((o) => selection[o.id]);
    return variants.find((v) => v.optionValueIds.length === chosen.length && hasAll(v, chosen)) ?? null;
}

// What choosing `valueId` for `optionId` would lead to, given the values chosen for the OTHER options.
export function valueState(options: productOption[], variants: productVariant[], selection: Selection, optionId: number, valueId: number): ValueState {
    const others = options.filter((o) => o.id !== optionId && selection[o.id] !== undefined).map((o) => selection[o.id]);
    const matching = variants.filter((v) => hasAll(v, [...others, valueId]));
    if (matching.length === 0) return "unavailable";
    return matching.some((v) => v.stock > 0) ? "available" : "soldOut";
}

// Chooses a value. Values of other options that no variant combines with the new one are unselected,
// so the customer never ends up with a combination that does not exist.
export function choose(options: productOption[], variants: productVariant[], selection: Selection, optionId: number, valueId: number): Selection {
    const next: Selection = { ...selection, [optionId]: valueId };
    for (const o of options) {
        if (o.id === optionId || next[o.id] === undefined) continue;
        if (!variants.some((v) => hasAll(v, [valueId, next[o.id]]))) delete next[o.id];
    }
    return next;
}

// The selection when the page opens: the variant from the URL (?variant=) if it is one of the product's
// active variants; otherwise only the options that have a single value (nothing else is pre-chosen).
export function initialSelection(options: productOption[], variants: productVariant[], variantIdFromUrl: number | null): Selection {
    const fromUrl = variantIdFromUrl !== null ? variants.find((v) => v.id === variantIdFromUrl) : undefined;
    if (fromUrl) return selectionOf(options, fromUrl);
    const selection: Selection = {};
    for (const o of options) if (o.values.length === 1) selection[o.id] = o.values[0].id;
    return selection;
}

export function selectionOf(options: productOption[], variant: productVariant): Selection {
    const selection: Selection = {};
    for (const o of options) {
        const value = o.values.find((v) => variant.optionValueIds.includes(v.id));
        if (value) selection[o.id] = value.id;
    }
    return selection;
}

// The first option (in display order) that is not chosen yet, for "Select a size"
export function firstMissingOption(options: productOption[], selection: Selection): productOption | null {
    return options.find((o) => selection[o.id] === undefined) ?? null;
}

// The image while the choice is incomplete: the image of a chosen value (e.g. the colour), if any
export function imageOfSelection(options: productOption[], selection: Selection): string | null {
    for (const o of options) {
        const value = o.values.find((v) => v.id === selection[o.id]);
        if (value?.imageUrl) return value.imageUrl;
    }
    return null;
}
