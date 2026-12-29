// Pure helpers for product variants: prices, combination keys, labels and name rules.
// No database access, so they are shared by the services, the seed and the tests.

export const CATALOG_LIMITS = {
    maxOptions: 3,
    maxValuesPerOption: 30,
    maxVariants: 100,
    maxNameLength: 50, // option names and values (VARCHAR(50))
} as const;

type Decimal = number | string; // DECIMAL columns come back from mysql2 as strings

export interface PriceDefaults {
    supplyPrice: Decimal;
    margin: Decimal;
}

export interface PriceOverrides {
    supplyPrice?: Decimal | null;
    margin?: Decimal | null;
}

// Cents from a DECIMAL(10,2); rounding removes float noise ("19.99" * 100 = 1998.9999…).
const toCents = (amount: Decimal): number => Math.round(Number(amount) * 100);
// Basis points from a DECIMAL(5,2) margin: 35.5 % -> 3550.
const toBasisPoints = (percent: Decimal): number => Math.round(Number(percent) * 100);

// finalPrice = supplyPrice × (1 + margin / 100), rounded half-up to the cent, in integer arithmetic
// so that e.g. 19.99 at 35.5 % is 27.09 every time (the float version can round either way).
export function computeFinalPrice(supplyPrice: Decimal, margin: Decimal): number {
    const scaled = toCents(supplyPrice) * (10000 + toBasisPoints(margin)); // cents × 10^4
    return Math.floor((scaled + 5000) / 10000) / 100;
}

// The price a variant sells for: its own supply price / margin where set, else the product's.
export function effectivePrice(product: PriceDefaults, variant: PriceOverrides) {
    const supplyPrice = Number(variant.supplyPrice ?? product.supplyPrice);
    const margin = Number(variant.margin ?? product.margin);
    return { supplyPrice, margin, finalPrice: computeFinalPrice(supplyPrice, margin) };
}

// Identifies a combination of option values, independent of order: [20, 10] -> "10-20".
// The default variant of a product without options has no values: "".
export function variantOptionKey(optionValueIds: number[]): string {
    return [...new Set(optionValueIds)].sort((a, b) => a - b).join("-");
}

export interface LabelPart {
    optionName: string;
    optionPosition: number;
    value: string;
}

// "Red / M": the values in the order of the product's options. Null for the default variant.
export function variantLabel(parts: LabelPart[]): string | null {
    if (parts.length === 0) return null;
    return [...parts]
        .sort((a, b) => a.optionPosition - b.optionPosition)
        .map((p) => p.value)
        .join(" / ");
}

// Option names and values as stored: trimmed, inner whitespace collapsed, the admin's casing kept.
export function normaliseName(text: string): string {
    return text.trim().replace(/\s+/g, " ");
}

// Names are unique per product / option regardless of case: "size" and "Size " are the same option.
export function nameKey(text: string): string {
    return normaliseName(text).toLocaleLowerCase("en");
}

// Option names: like nameKey, with British / American spellings as one name ("Colour" = "Color"), so a
// product's "Colour" matches the category's "Color" template and is stored as "Color".
const OPTION_ALIASES: Record<string, string> = { colour: "color", colours: "color", colors: "color" };
export function optionKey(name: string): string {
    const key = nameKey(name);
    return OPTION_ALIASES[key] ?? key;
}

export function sameName(a: string, b: string): boolean {
    return nameKey(a) === nameKey(b);
}

// The image shown for a variant: its own, else the first value (in option order) that has one
// (typically the colour), else the product's.
export function resolveVariantImage(
    variantImageUrl: string | null | undefined,
    values: { optionPosition: number; imageUrl: string | null | undefined }[],
    productImageUrl: string,
): string {
    if (variantImageUrl) return variantImageUrl;
    const fromValue = [...values].sort((a, b) => a.optionPosition - b.optionPosition).find((v) => v.imageUrl);
    return fromValue?.imageUrl ?? productImageUrl;
}
