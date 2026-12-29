import { Op, Transaction, UniqueConstraintError } from "sequelize";
import sequelize from "../../config/database";
import { Product } from "../../models/product.model";
import { ProductCategory } from "../../models/category.model";
import { ProductOption } from "../../models/productOption.model";
import { ProductOptionValue } from "../../models/productOptionValue.model";
import { ProductVariant } from "../../models/productVariant.model";
import { ProductVariantValue } from "../../models/productVariantValue.model";
import { CartProduct } from "../../models/cartProduct.model";
import { OrderProduct } from "../../models/orderProduct.model";
import { BadRequestError, ConflictError, NotFoundError } from "../../errors/AppError";
import type { OptionInput, ProductDocument, VariantInput } from "../../validation/product.schemas";
import { recomputeProductAggregates } from "./aggregates";
import { effectivePrice, nameKey, normaliseName, optionKey, variantOptionKey } from "./pricing";
import { applyTemplateSpelling, loadCategoryTemplates } from "./templates";

// Creates and updates a product with its options and variants, in ONE transaction
// (PRODUCT-VARIANTS-PLAN-PART1.md Phase 5). The request is validated by product.schemas.ts first.
//
// With `options` + `variants` the request is the full set: what is missing is removed —
//   variant:  archived if it was ever ordered (orders point to it; its SKU is freed), else deleted
//             (with its cart lines). Re-adding an archived combination brings it back (same id).
//   value / option: archived if a variant (archived ones included) still uses it, else deleted.
// Option names / values matching a template of the product's category are stored with the template's spelling.
// Without them (the pre-variants admin form): only the product fields, and `stock` is the stock of the
// only variant of a product without options.
//
// Locks the product, then its variants (the lock order of services/catalog/stock.ts).

export const MAX_PRICE = 99999999.99; // DECIMAL(10,2)

interface VariantRow {
    variant: ProductVariant;
    valueIds: number[];
}

// `outer`: run inside that transaction instead of an own one (the Excel import creates a whole file in one
// transaction: all products or none, EXCEL-TEMPLATES-PLAN.md Phase 7).
export async function createProduct(doc: ProductDocument, outer?: Transaction): Promise<number> {
    const run = async (t: Transaction) => {
        await checkCategory(doc.productCategoryId!, doc.isActive === true, t);
        checkPrice(doc.supplyPrice!, doc.margin!, "The price");
        const product = await Product.create(
            {
                name: doc.name!,
                description: doc.description!,
                productCategoryId: doc.productCategoryId!,
                supplyPrice: doc.supplyPrice!,
                margin: doc.margin!,
                finalPrice: effectivePrice(doc as { supplyPrice: number; margin: number }, {}).finalPrice, // replaced by the aggregate below
                ...(doc.imageUrl && { imageUrl: doc.imageUrl }), // "" -> model default placeholder
                isActive: doc.isActive ?? true,
                sizeGuide: doc.sizeGuide ?? null,
                reviewsCount: 0,
            },
            { transaction: t },
        );
        const variants = doc.variants ?? [{ values: {}, stock: doc.stock ?? 0 }];
        await syncCatalog(product, doc.options ?? [], variants, [], [], t);
        await finish(product, doc, t);
        return product.id;
    };
    return outer ? run(outer) : sequelize.transaction(run);
}

export async function updateProduct(productId: number, doc: ProductDocument): Promise<void> {
    await sequelize.transaction(async (t) => {
        const product = await Product.findByPk(productId, { transaction: t, lock: t.LOCK.UPDATE });
        if (!product) throw new NotFoundError("Product not found");
        const existing = await loadExisting(productId, t);

        if (doc.productCategoryId !== undefined || doc.isActive === true) {
            await checkCategory(doc.productCategoryId ?? product.productCategoryId, doc.isActive === true, t);
        }
        for (const field of ["name", "description", "productCategoryId", "supplyPrice", "margin", "imageUrl", "isActive", "sizeGuide"] as const) {
            if (doc[field] !== undefined) product.set(field, doc[field] as never);
        }
        checkPrice(product.supplyPrice, product.margin, "The price");
        await product.save({ transaction: t });

        if (doc.variants !== undefined) {
            await syncCatalog(product, doc.options!, doc.variants, existing.options, existing.variants, t);
        } else {
            await updateWithoutCatalog(product, doc, existing.variants, t);
        }
        await finish(product, doc, t);
    });
}

// ── Steps ────────────────────────────────────────────────────────────────────────────────────────

async function checkCategory(categoryId: number, activating: boolean, t: Transaction) {
    const category = await ProductCategory.findByPk(categoryId, { transaction: t });
    if (!category) throw new NotFoundError("Category not found");
    if (activating && !category.isActive) throw new BadRequestError("Cannot activate a product in an inactive category");
}

function checkPrice(supplyPrice: number | string, margin: number | string, what: string) {
    if (effectivePrice({ supplyPrice, margin }, {}).finalPrice > MAX_PRICE) {
        throw new BadRequestError(`${what} (supply price × margin) would be above the maximum of $99,999,999.99`);
    }
}

async function loadExisting(productId: number, t: Transaction) {
    const options = await ProductOption.findAll({
        where: { productId },
        include: [{ model: ProductOptionValue, as: "values" }],
        transaction: t,
    });
    // Locked after the product (lock order). Archived ones included: a combination can come back.
    const variants = await ProductVariant.findAll({
        where: { productId },
        include: [{ model: ProductVariantValue, as: "variantValues", attributes: ["optionValueId"] }],
        order: [["id", "ASC"]],
        lock: t.LOCK.UPDATE,
        transaction: t,
    });
    return {
        options,
        variants: variants.map((v) => ({ variant: v, valueIds: (v.variantValues ?? []).map((x) => x.optionValueId) })),
    };
}

// Pre-variants form: product fields only. `stock` sets the only variant of a product without options.
async function updateWithoutCatalog(product: Product, doc: ProductDocument, existing: VariantRow[], t: Transaction) {
    const live = existing.filter((r) => r.variant.archivedAt === null);
    if (doc.stock !== undefined) {
        if (product.hasOptions) {
            if (doc.stock !== product.stock) throw new BadRequestError("This product has options: its stock is set per variant");
        } else if (live[0]) {
            await live[0].variant.update({ stock: doc.stock }, { transaction: t });
        }
    }
    // The product's default supply price / margin may have changed: re-price the variants that inherit them
    for (const { variant } of live) {
        await variant.update({ finalPrice: effectivePrice(product, variant).finalPrice }, { transaction: t });
    }
}

async function syncCatalog(product: Product, sentOptions: OptionInput[], variants: VariantInput[], oldOptions: ProductOption[], oldVariants: VariantRow[], t: Transaction) {
    // 0. Names / values matching a template of the product's (possibly new) category take the template's
    //    spelling (PART2 Phase 1), e.g. "colour" -> "Color". The variants name the options as SENT, so the
    //    value ids below are keyed by the sent option name.
    const options = applyTemplateSpelling(sentOptions, await loadCategoryTemplates(product.productCategoryId, t));

    // 1. Options and values: update / create / bring back; remember the ids by name for the variants
    const valueId = new Map<string, number>(); // "optionKey|valueKey" -> value id
    const keptOptionIds = new Set<number>();
    const keptValueIds = new Set<number>();

    for (const [position, input] of options.entries()) {
        const option =
            (input.id !== undefined ? oldOptions.find((o) => o.id === input.id) : undefined) ??
            oldOptions.find((o) => !keptOptionIds.has(o.id) && optionKey(o.name) === optionKey(input.name));
        if (input.id !== undefined && option?.id !== input.id) throw new BadRequestError(`Option ${input.id} does not belong to this product`);

        const fields = { name: normaliseName(input.name), displayType: input.displayType ?? "buttons", position, archivedAt: null };
        const saved = option ? await option.update(fields, { transaction: t }) : await ProductOption.create({ productId: product.id, ...fields }, { transaction: t });
        keptOptionIds.add(saved.id);

        const oldValues = option?.values ?? [];
        const usedHere = new Set<number>();
        for (const [valuePosition, v] of input.values.entries()) {
            const value =
                (v.id !== undefined ? oldValues.find((x) => x.id === v.id) : undefined) ??
                oldValues.find((x) => !usedHere.has(x.id) && nameKey(x.value) === nameKey(v.value));
            if (v.id !== undefined && value?.id !== v.id) throw new BadRequestError(`Value ${v.id} does not belong to ${input.name}`);

            const valueFields = {
                value: normaliseName(v.value),
                position: valuePosition,
                swatchHex: v.swatchHex ?? null,
                imageUrl: v.imageUrl || null,
                archivedAt: null,
            };
            const savedValue = value
                ? await value.update(valueFields, { transaction: t })
                : await ProductOptionValue.create({ optionId: saved.id, ...valueFields }, { transaction: t });
            usedHere.add(savedValue.id);
            keptValueIds.add(savedValue.id);
            valueId.set(`${nameKey(sentOptions[position].name)}|${nameKey(sentOptions[position].values[valuePosition].value)}`, savedValue.id);
        }
    }

    // 2. Variants. SKUs of this product are freed first, so variants can swap or take over SKUs.
    await ProductVariant.update({ sku: null }, { where: { productId: product.id }, transaction: t });
    await checkSkusFree(product.id, variants, t);

    const byKey = new Map(oldVariants.map((r) => [r.variant.optionKey, r]));
    const keptVariantIds = new Set<number>();
    const stockChanged: { id: number; values: Record<string, string>; stockBefore: number; stock: number }[] = [];

    for (const [position, input] of variants.entries()) {
        const ids = Object.entries(input.values).map(([name, value]) => valueId.get(`${nameKey(name)}|${nameKey(value)}`)!);
        const key = variantOptionKey(ids);
        const match = byKey.get(key);
        if (input.id !== undefined && match?.variant.id !== input.id) {
            throw new BadRequestError("The options of an existing variant cannot be changed: remove it and add the new combination");
        }

        const current = match?.variant;
        // Lost update guard: the stock changed since the form was loaded (e.g. an order came in)
        if (current && input.stockBefore !== undefined && current.stock !== input.stockBefore && input.stock !== input.stockBefore) {
            stockChanged.push({ id: current.id, values: input.values, stockBefore: input.stockBefore, stock: current.stock });
        }
        // Stock left as loaded: keep the current value (orders taken meanwhile stay counted)
        const stock = current && input.stockBefore !== undefined && input.stock === input.stockBefore ? current.stock : input.stock;

        const overrides = { supplyPrice: input.supplyPrice ?? null, margin: input.margin ?? null };
        const price = effectivePrice(product, overrides);
        if (price.finalPrice > MAX_PRICE) throw new BadRequestError(`The price of variant ${describe(input.values)} would be above the maximum of $99,999,999.99`);

        const fields = {
            sku: input.sku?.trim() || null,
            ...overrides,
            finalPrice: price.finalPrice,
            stock,
            imageUrl: input.imageUrl || null,
            isActive: input.isActive ?? true,
            isDefault: position === 0,
            position,
            archivedAt: null,
        };
        if (current) {
            current.set(fields);
            // The SKUs were cleared above by a bulk UPDATE that this instance does not know about: it still
            // holds the old SKU, so an unchanged SKU would not count as a change and would stay cleared.
            current.changed("sku", true);
            await current.save({ transaction: t });
            keptVariantIds.add(current.id);
        } else {
            const created = await ProductVariant.create({ productId: product.id, optionKey: key, ...fields }, { transaction: t });
            await ProductVariantValue.bulkCreate(ids.map((optionValueId) => ({ variantId: created.id, optionValueId })), { transaction: t });
            keptVariantIds.add(created.id);
        }
    }
    if (stockChanged.length > 0) {
        throw new ConflictError("The stock of some variants changed while you were editing (orders came in). Review the current stock and save again.", {
            code: "STOCK_CHANGED",
            variants: stockChanged,
        });
    }

    // 3. Variants that are no longer in the list: archived if ordered, else deleted (with their cart lines)
    const removed = oldVariants.filter((r) => !keptVariantIds.has(r.variant.id) && r.variant.archivedAt === null).map((r) => r.variant.id);
    if (removed.length > 0) {
        const ordered = new Set(
            (await OrderProduct.findAll({ where: { variantId: removed }, attributes: ["variantId"], group: ["variantId"], transaction: t })).map((o) => o.variantId),
        );
        const toArchive = removed.filter((id) => ordered.has(id));
        const toDelete = removed.filter((id) => !ordered.has(id));
        if (toArchive.length) {
            await ProductVariant.update({ archivedAt: new Date(), isDefault: false, sku: null }, { where: { id: toArchive }, transaction: t });
        }
        if (toDelete.length) {
            await CartProduct.destroy({ where: { variantId: toDelete }, transaction: t });
            await ProductVariantValue.destroy({ where: { variantId: toDelete }, transaction: t });
            await ProductVariant.destroy({ where: { id: toDelete }, transaction: t });
        }
    }

    // 4. Values and options no longer in the list: archived if a variant still uses them, else deleted
    const oldValues = oldOptions.flatMap((o) => o.values ?? []);
    const droppedValues = oldValues.filter((v) => !keptValueIds.has(v.id)).map((v) => v.id);
    if (droppedValues.length) {
        const used = new Set(
            (await ProductVariantValue.findAll({ where: { optionValueId: droppedValues }, attributes: ["optionValueId"], transaction: t })).map((x) => x.optionValueId),
        );
        const archive = droppedValues.filter((id) => used.has(id));
        const remove = droppedValues.filter((id) => !used.has(id));
        if (archive.length) await ProductOptionValue.update({ archivedAt: new Date() }, { where: { id: archive, archivedAt: null }, transaction: t });
        if (remove.length) await ProductOptionValue.destroy({ where: { id: remove }, transaction: t });
    }
    for (const option of oldOptions.filter((o) => !keptOptionIds.has(o.id))) {
        const left = await ProductOptionValue.count({ where: { optionId: option.id }, transaction: t });
        if (left > 0) await option.update({ archivedAt: option.archivedAt ?? new Date() }, { transaction: t });
        else await option.destroy({ transaction: t });
    }
}

// SKUs must be unique in the whole shop. Checked here for a clear message (the unique index is the backstop).
async function checkSkusFree(productId: number, variants: VariantInput[], t: Transaction) {
    const skus = variants.map((v) => v.sku?.trim()).filter((s): s is string => !!s);
    if (skus.length === 0) return;
    const taken = await ProductVariant.findOne({
        where: { sku: skus, productId: { [Op.ne]: productId } },
        include: [{ model: Product, as: "Product", attributes: ["name"] }],
        transaction: t,
    });
    if (taken) throw new ConflictError(`SKU ${taken.sku} is already used by "${taken.Product?.name}"`, { code: "SKU_TAKEN", sku: taken.sku });
}

// Aggregates, then the rule "active only with stock": activating a product without stock is refused;
// a product whose stock was set to 0 becomes inactive (as when it sells out).
async function finish(product: Product, doc: ProductDocument, t: Transaction) {
    await recomputeProductAggregates([product.id], t);
    await product.reload({ transaction: t });
    if (product.isActive && product.stock === 0) {
        if (doc.isActive === true) throw new BadRequestError("A product can only be active when it has stock");
        await product.update({ isActive: false }, { transaction: t });
    }
}

const describe = (values: Record<string, string>) => Object.values(values).join(" / ") || "(default)";

// Maps a unique-index race (another admin saved the same SKU at the same moment) to a clear 409.
export function mapSaveError(error: unknown): unknown {
    if (error instanceof UniqueConstraintError && error.errors.some((e) => e.path === "sku" || /sku/i.test(String(e.path)))) {
        return new ConflictError("This SKU is already used by another product", { code: "SKU_TAKEN" });
    }
    return error;
}
