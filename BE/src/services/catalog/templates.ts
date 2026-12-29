import { Transaction } from "sequelize";
import sequelize from "../../config/database";
import { ProductCategory } from "../../models/category.model";
import { CategoryOptionTemplate } from "../../models/categoryOptionTemplate.model";
import { CategoryOptionTemplateValue } from "../../models/categoryOptionTemplateValue.model";
import type { OptionDisplayType } from "../../models/productOption.model";
import { NotFoundError } from "../../errors/AppError";
import type { OptionTemplatesDocument } from "../../validation/category.schemas";
import { nameKey, normaliseName, optionKey } from "./pricing";

// Category option templates (PRODUCT-VARIANTS-PLAN-PART2.md Phase 1).
// A template is copied into a product by the admin form; afterwards the product owns its options. The only
// lasting link: on every product save, option names / values matching a template of the product's category
// (case-insensitively) are stored with the template's spelling, so "size" / "m" become "Size" / "M" and
// storefront filters group them with the other products of the category.

export interface TemplateValueView {
    value: string;
    swatchHex: string | null;
    position: number;
}

export interface TemplateView {
    name: string;
    displayType: OptionDisplayType;
    position: number;
    values: TemplateValueView[];
}

// ── Pure ─────────────────────────────────────────────────────────────────────────────────────────

interface SpellableOption {
    name: string;
    values: { value: string; swatchHex?: string | null }[];
}

// Returns the options with the template's spelling for matching names / values, and the template's swatch
// colour for values that have none. Everything else (ids, display type, images, order, values that are not
// in the template) is kept as sent. Option names are matched with optionKey ("Colour" = "Color").
export function applyTemplateSpelling<T extends SpellableOption>(options: T[], templates: TemplateView[]): T[] {
    if (templates.length === 0) return options;
    const byName = new Map(templates.map((t) => [optionKey(t.name), { name: t.name, values: new Map(t.values.map((v) => [nameKey(v.value), v])) }]));
    return options.map((option) => {
        const template = byName.get(optionKey(option.name));
        if (!template) return option;
        return {
            ...option,
            name: template.name,
            values: option.values.map((v) => {
                const match = template.values.get(nameKey(v.value));
                if (!match) return v;
                return { ...v, value: match.value, swatchHex: v.swatchHex ?? match.swatchHex };
            }),
        };
    });
}

// ── Database ─────────────────────────────────────────────────────────────────────────────────────

export async function loadCategoryTemplates(categoryId: number, t?: Transaction): Promise<TemplateView[]> {
    const rows = await CategoryOptionTemplate.findAll({
        where: { categoryId },
        include: [{ model: CategoryOptionTemplateValue, as: "values" }],
        order: [
            ["position", "ASC"],
            ["id", "ASC"],
            [{ model: CategoryOptionTemplateValue, as: "values" }, "position", "ASC"],
            [{ model: CategoryOptionTemplateValue, as: "values" }, "id", "ASC"],
        ],
        transaction: t,
    });
    return rows.map((r) => ({
        name: r.name,
        displayType: r.displayType,
        position: r.position,
        values: (r.values ?? []).map((v) => ({ value: v.value, swatchHex: v.swatchHex, position: v.position })),
    }));
}

// Replaces the category's templates with `doc` in one transaction. Nothing references a template (products
// copy them), so the old rows are simply deleted. Locks the category row so two admins saving the same
// category at once are serialised instead of failing on the unique index.
export async function replaceCategoryTemplates(categoryId: number, doc: OptionTemplatesDocument): Promise<TemplateView[]> {
    return sequelize.transaction(async (t) => {
        const category = await ProductCategory.findByPk(categoryId, { transaction: t, lock: t.LOCK.UPDATE });
        if (!category) throw new NotFoundError("Category not found");

        await CategoryOptionTemplate.destroy({ where: { categoryId }, transaction: t }); // values: ON DELETE CASCADE
        for (const [position, option] of doc.options.entries()) {
            const template = await CategoryOptionTemplate.create(
                { categoryId, name: normaliseName(option.name), displayType: option.displayType ?? "buttons", position },
                { transaction: t },
            );
            await CategoryOptionTemplateValue.bulkCreate(
                option.values.map((v, i) => ({ templateId: template.id, value: normaliseName(v.value), swatchHex: v.swatchHex?.toLowerCase() ?? null, position: i })),
                { transaction: t },
            );
        }
        return loadCategoryTemplates(categoryId, t);
    });
}
