import { z } from "zod";
import { decimal, id, idParams, nonEmptyString } from "./common.schemas";
import { OPTION_DISPLAY_TYPES } from "../models/productOption.model";
import { CATALOG_LIMITS, nameKey, optionKey } from "../services/catalog/pricing";
import { sizeGuideSchema } from "./sizeGuide.schemas";

const imageUrl = z.union([z.literal(""), z.url({ protocol: /^https?$/ }).max(2048)]);
const supplyPrice = decimal(0.01, 99999999.99); // DECIMAL(10,2)
const margin = decimal(0, 999.99); // DECIMAL(5,2)
const stock = z.number().int().min(0).max(4294967295);
const name50 = nonEmptyString(CATALOG_LIMITS.maxNameLength);

// ── Options and variants (PRODUCT-VARIANTS-PLAN-PART1.md Phase 5) ───────────────────────────────

// Shared with the category option templates (category.schemas.ts)
export const optionName = name50;
export const swatchHex = z.string().regex(/^#[0-9a-fA-F]{6}$/, "must be a colour like #c0392b");

const optionValueInput = z.strictObject({
    id: id.optional(),
    value: name50,
    swatchHex: swatchHex.nullable().optional(),
    imageUrl: imageUrl.nullable().optional(),
});

const optionInput = z.strictObject({
    id: id.optional(),
    name: name50,
    displayType: z.enum(OPTION_DISPLAY_TYPES).optional(),
    values: z.array(optionValueInput).min(1, "needs at least one value").max(CATALOG_LIMITS.maxValuesPerOption),
});

const variantInput = z.strictObject({
    id: id.optional(),
    // Option name -> value text, e.g. { "Color": "Red", "Size": "M" }; {} for a product without options
    values: z.record(z.string(), z.string()),
    sku: z
        .union([z.literal(""), z.string().trim().regex(/^[A-Za-z0-9._-]{1,64}$/, "may only contain letters, digits, '.', '_' and '-' (max 64)")])
        .nullable()
        .optional(),
    supplyPrice: supplyPrice.nullable().optional(), // null = the product's
    margin: margin.nullable().optional(), // null = the product's
    stock,
    // The stock the form loaded. If the stock changed since (an order came in), the save is refused
    // with 409 STOCK_CHANGED instead of overwriting it.
    stockBefore: stock.optional(),
    imageUrl: imageUrl.nullable().optional(),
    isActive: z.boolean().optional(),
});

export type OptionInput = z.infer<typeof optionInput>;
export type VariantInput = z.infer<typeof variantInput>;

// Rules the shapes alone cannot express. Returns the problems as [path, message]; empty when valid.
//   - options and variants are sent together
//   - names unique per product / values unique per option, compared case-insensitively
//   - a product without options has exactly one variant, with no values
//   - each variant has exactly one existing value of each option, and no combination twice
export function catalogProblems(doc: { options?: OptionInput[]; variants?: VariantInput[]; stock?: number }): [(string | number)[], string][] {
    const problems: [(string | number)[], string][] = [];
    if ((doc.options === undefined) !== (doc.variants === undefined)) {
        problems.push([[doc.options === undefined ? "options" : "variants"], "options and variants must be sent together"]);
        return problems;
    }
    if (doc.options === undefined || doc.variants === undefined) return problems;
    if (doc.stock !== undefined) problems.push([["stock"], "is set per variant when variants are sent"]);

    const optionNames = new Map<string, Set<string>>(); // name key -> value keys
    doc.options.forEach((o, i) => {
        const key = nameKey(o.name);
        if (optionNames.has(key) || [...optionNames.keys()].some((k) => optionKey(k) === optionKey(key))) problems.push([["options", i, "name"], `"${o.name}" is used twice`]);
        const values = new Set<string>();
        o.values.forEach((v, j) => {
            if (values.has(nameKey(v.value))) problems.push([["options", i, "values", j, "value"], `"${v.value}" is used twice in ${o.name}`]);
            values.add(nameKey(v.value));
        });
        if (!optionNames.has(key)) optionNames.set(key, values);
    });
    // Checking the variants against duplicated options would only add confusing follow-up errors
    if (problems.length > 0) return problems;

    if (doc.options.length === 0 && doc.variants.length !== 1) {
        problems.push([["variants"], "a product without options has exactly one variant"]);
    }

    const combinations = new Set<string>();
    doc.variants.forEach((v, i) => {
        const given = Object.entries(v.values).map(([name, value]) => [nameKey(name), nameKey(value)] as const);
        const givenNames = new Set(given.map(([name]) => name));
        if (givenNames.size !== given.length || givenNames.size !== optionNames.size || [...givenNames].some((n) => !optionNames.has(n))) {
            problems.push([["variants", i, "values"], `must have exactly one value of each option (${doc.options!.map((o) => o.name).join(", ") || "none"})`]);
            return;
        }
        const unknown = given.find(([name, value]) => !optionNames.get(name)!.has(value));
        if (unknown) {
            problems.push([["variants", i, "values"], `"${v.values[Object.keys(v.values).find((k) => nameKey(k) === unknown[0])!]}" is not a value of that option`]);
            return;
        }
        const combination = given
            .map(([name, value]) => `${name}=${value}`)
            .sort()
            .join("|");
        if (combinations.has(combination)) problems.push([["variants", i, "values"], "this combination is used twice"]);
        combinations.add(combination);
    });

    const skus = doc.variants.map((v) => v.sku?.trim()).filter((s): s is string => !!s);
    const seen = new Set<string>();
    for (const [i, sku] of skus.entries()) {
        if (seen.has(sku.toLowerCase())) problems.push([["variants", i, "sku"], `"${sku}" is used twice`]);
        seen.add(sku.toLowerCase());
    }
    return problems;
}

const withCatalogRules = <T extends z.ZodType<{ options?: OptionInput[]; variants?: VariantInput[]; stock?: number }>>(schema: T) =>
    schema.superRefine((doc, ctx) => {
        for (const [path, message] of catalogProblems(doc)) ctx.addIssue({ code: "custom", path, message });
    });

// Only the fields an admin may set. Server-controlled fields (id, finalPrice, maxPrice, hasOptions,
// starReview, reviewsCount, createdAt, updatedAt) are rejected.
const productFields = {
    name: nonEmptyString(255),
    description: nonEmptyString(10000),
    productCategoryId: id,
    supplyPrice, // default for the variants
    margin, // default for the variants
    // Without options/variants (the pre-variants form): the stock of the product's only variant
    stock,
    imageUrl,
    isActive: z.boolean(),
    sizeGuide: sizeGuideSchema.nullable(), // own size guide; null = the category's
    options: z.array(optionInput).max(CATALOG_LIMITS.maxOptions),
    variants: z.array(variantInput).min(1).max(CATALOG_LIMITS.maxVariants),
};

// POST /app/admin/products/create
export const createProductSchema = withCatalogRules(
    z.strictObject({
        ...productFields,
        stock: productFields.stock.optional(),
        imageUrl: imageUrl.optional(),
        isActive: productFields.isActive.optional(),
        sizeGuide: productFields.sizeGuide.optional(),
        options: productFields.options.optional(),
        variants: productFields.variants.optional(),
    }),
);

// PATCH /app/admin/products/update/:productId
export const updateProductSchema = withCatalogRules(z.strictObject(productFields).partial());

export type ProductDocument = z.infer<typeof updateProductSchema>;

// PATCH /app/admin/products/bulk-update
export const bulkUpdateProductsSchema = z.strictObject({
    ids: z.array(id).min(1, "ids must be a non-empty array").max(1000),
    update: z
        .strictObject({
            stock: productFields.stock.optional(),
            isActive: z.boolean().optional(),
        })
        .refine((u) => u.stock !== undefined || u.isActive !== undefined, "No valid fields to update"),
});

export const productIdParams = idParams("productId");
