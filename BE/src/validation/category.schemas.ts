import { z } from "zod";
import { idParams, nonEmptyString } from "./common.schemas";
import { optionName, swatchHex } from "./product.schemas";
import { OPTION_DISPLAY_TYPES } from "../models/productOption.model";
import { CATALOG_LIMITS, nameKey, optionKey } from "../services/catalog/pricing";

// POST /app/admin/categories
export const createCategorySchema = z.strictObject({
    categoryName: nonEmptyString(255),
});

export const categoryIdParams = idParams("id");

// PUT /app/admin/categories/:id/option-templates — the whole list (replaces the current one).
// Same limits and name rules as a product's options (PRODUCT-VARIANTS-PLAN-PART2.md Phase 1).
const templateValue = z.strictObject({
    value: optionName,
    swatchHex: swatchHex.nullable().optional(),
});

const templateOption = z.strictObject({
    name: optionName,
    displayType: z.enum(OPTION_DISPLAY_TYPES).optional(),
    values: z.array(templateValue).min(1, "needs at least one value").max(CATALOG_LIMITS.maxValuesPerOption),
});

export const optionTemplatesSchema = z
    .strictObject({ options: z.array(templateOption).max(CATALOG_LIMITS.maxOptions) })
    .superRefine((doc, ctx) => {
        const names = new Set<string>();
        doc.options.forEach((o, i) => {
            if (names.has(optionKey(o.name))) ctx.addIssue({ code: "custom", path: ["options", i, "name"], message: `"${o.name}" is used twice` });
            names.add(optionKey(o.name));
            const values = new Set<string>();
            o.values.forEach((v, j) => {
                if (values.has(nameKey(v.value))) ctx.addIssue({ code: "custom", path: ["options", i, "values", j, "value"], message: `"${v.value}" is used twice in ${o.name}` });
                values.add(nameKey(v.value));
            });
        });
    });

export type OptionTemplatesDocument = z.infer<typeof optionTemplatesSchema>;
