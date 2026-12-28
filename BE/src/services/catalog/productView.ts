import { Transaction } from "sequelize";
import { Product } from "../../models/product.model";
import { ProductCategory } from "../../models/category.model";
import { ProductOption, OptionDisplayType } from "../../models/productOption.model";
import { ProductOptionValue } from "../../models/productOptionValue.model";
import { ProductVariant } from "../../models/productVariant.model";
import { ProductVariantValue } from "../../models/productVariantValue.model";
import { effectivePrice, resolveVariantImage, variantLabel } from "./pricing";

// Loads variants and options and shapes them for the API. One place for the JSON shapes, so the cart,
// guest cart preview, checkout snapshots and product page describe a variant the same way.

// ── Variants for cart / order lines ──────────────────────────────────────────────────────────────

export interface VariantDetails {
    variantId: number;
    productId: number;
    name: string; // product name
    variantLabel: string | null; // "Red / M", null for the default variant of a product without options
    options: { name: string; value: string }[]; // in option order
    sku: string | null;
    price: number; // variant finalPrice
    supplyPrice: number; // effective (variant override or product default). INTERNAL: never sent to customers
    stock: number;
    imageUrl: string; // resolved: variant -> value (colour) -> product
    category: string;
    starReview: number | null;
    // Can be bought: product, category and variant active and the variant not archived (stock is separate)
    isActive: boolean;
}

const productInclude = {
    model: Product,
    as: "Product",
    attributes: ["id", "name", "imageUrl", "supplyPrice", "margin", "isActive", "starReview"],
    include: [{ model: ProductCategory, as: "ProductCategory", attributes: ["categoryName", "isActive"] }],
};

const valuesInclude = {
    model: ProductVariantValue,
    as: "variantValues",
    attributes: ["optionValueId"],
    include: [
        {
            model: ProductOptionValue,
            as: "optionValue",
            attributes: ["id", "value", "imageUrl", "position"],
            include: [{ model: ProductOption, as: "option", attributes: ["id", "name", "position"] }],
        },
    ],
};

type VariantRow = ProductVariant & { Product: Product & { ProductCategory?: ProductCategory } };

function valueParts(variant: ProductVariant) {
    return (variant.variantValues ?? [])
        .map((vv) => vv.optionValue)
        .filter((v): v is ProductOptionValue => !!v?.option)
        .map((v) => ({ optionName: v.option!.name, optionPosition: v.option!.position, value: v.value, imageUrl: v.imageUrl }))
        .sort((a, b) => a.optionPosition - b.optionPosition);
}

function toDetails(variant: VariantRow): VariantDetails {
    const product = variant.Product;
    const parts = valueParts(variant);
    return {
        variantId: variant.id,
        productId: variant.productId,
        name: product.name,
        variantLabel: variantLabel(parts),
        options: parts.map((p) => ({ name: p.optionName, value: p.value })),
        sku: variant.sku,
        price: Number(variant.finalPrice),
        supplyPrice: effectivePrice(product, variant).supplyPrice,
        stock: variant.stock,
        imageUrl: resolveVariantImage(variant.imageUrl, parts, product.imageUrl),
        category: product.ProductCategory?.categoryName ?? "",
        starReview: product.starReview ?? null,
        isActive: product.isActive && product.ProductCategory?.isActive !== false && variant.isActive && variant.archivedAt === null,
    };
}

// What customers may see of a variant (cart lines, guest cart): everything except the supply price (our cost).
export type PublicVariantDetails = Omit<VariantDetails, "supplyPrice">;
export function toPublicVariant(details: VariantDetails): PublicVariantDetails {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { supplyPrice, ...rest } = details;
    return rest;
}

// Variants by id (missing ids are simply absent from the map).
export async function loadVariantDetails(variantIds: number[], transaction?: Transaction): Promise<Map<number, VariantDetails>> {
    const ids = [...new Set(variantIds)];
    if (ids.length === 0) return new Map();
    const variants = (await ProductVariant.findAll({
        where: { id: ids },
        include: [productInclude, valuesInclude],
        transaction,
    })) as VariantRow[];
    return new Map(variants.map((v) => [v.id, toDetails(v)]));
}

// ── Options and variants of one product (product page, admin form) ───────────────────────────────

export interface OptionView {
    id: number;
    name: string;
    displayType: OptionDisplayType;
    position: number;
    values: { id: number; value: string; swatchHex: string | null; imageUrl: string | null; position: number }[];
}

export interface VariantView {
    id: number;
    sku: string | null;
    price: number;
    stock: number;
    imageUrl: string; // resolved
    label: string | null;
    optionValueIds: number[];
    isActive: boolean;
    isDefault: boolean;
    // admin only (see loadProductOptions `admin`)
    ownImageUrl?: string | null;
    supplyPrice?: number | null;
    margin?: number | null;
}

// Storefront (default): active, non-archived variants and non-archived values.
// Admin: also inactive variants and the raw overrides; archived options/values/variants are never returned.
export async function loadProductOptions(
    product: Pick<Product, "id" | "imageUrl">,
    { admin = false }: { admin?: boolean } = {},
): Promise<{ options: OptionView[]; variants: VariantView[] }> {
    const options = await ProductOption.findAll({
        where: { productId: product.id, archivedAt: null },
        include: [{ model: ProductOptionValue, as: "values", where: { archivedAt: null }, required: false }],
        order: [
            ["position", "ASC"],
            ["id", "ASC"],
        ],
    });
    const variants = await ProductVariant.findAll({
        where: { productId: product.id, archivedAt: null, ...(admin ? {} : { isActive: true }) },
        include: [valuesInclude],
        order: [
            ["position", "ASC"],
            ["id", "ASC"],
        ],
    });

    const optionViews: OptionView[] = options.map((o) => ({
        id: o.id,
        name: o.name,
        displayType: o.displayType,
        position: o.position,
        values: [...(o.values ?? [])]
            .sort((a, b) => a.position - b.position || a.id - b.id)
            .map((v) => ({ id: v.id, value: v.value, swatchHex: v.swatchHex, imageUrl: v.imageUrl, position: v.position })),
    }));

    const variantViews: VariantView[] = variants.map((v) => {
        const parts = valueParts(v);
        return {
            id: v.id,
            sku: v.sku,
            price: Number(v.finalPrice),
            stock: v.stock,
            imageUrl: resolveVariantImage(v.imageUrl, parts, product.imageUrl),
            label: variantLabel(parts),
            optionValueIds: (v.variantValues ?? []).map((vv) => vv.optionValueId).sort((a, b) => a - b),
            isActive: v.isActive,
            isDefault: v.isDefault,
            ...(admin && {
                ownImageUrl: v.imageUrl,
                supplyPrice: v.supplyPrice === null ? null : Number(v.supplyPrice),
                margin: v.margin === null ? null : Number(v.margin),
            }),
        };
    });

    return { options: optionViews, variants: variantViews };
}

