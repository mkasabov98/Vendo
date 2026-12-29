// Options and variants for the demo catalogue (PRODUCT-VARIANTS-PLAN-PART1.md, Phase 2). Used by seed.ts.
//
// Every product gets variants:
//   - clothing: Color (swatches) × Size; trousers use waist sizes
//   - footwear: Size (EU)
//   - a few accessories: Color only; the bike helmet: Size as a dropdown
//   - everything else: one default variant holding the product's stock
// Stock is spread over the combinations deterministically (same data on every seed), with some
// combinations left out ("not made") and some sold out, so the storefront shows every state.
import { Product } from "./models/product.model";
import { ProductOption, OptionDisplayType } from "./models/productOption.model";
import { ProductOptionValue } from "./models/productOptionValue.model";
import { ProductVariant } from "./models/productVariant.model";
import { ProductVariantValue } from "./models/productVariantValue.model";
import { recomputeProductAggregates } from "./services/catalog/aggregates";
import { effectivePrice, nameKey, variantOptionKey } from "./services/catalog/pricing";
import { loadVariantDetails, VariantDetails } from "./services/catalog/productView";
import { ProductCategory } from "./models/category.model";
import { CategoryOptionTemplate } from "./models/categoryOptionTemplate.model";
import { CategoryOptionTemplateValue } from "./models/categoryOptionTemplateValue.model";
import { sizeGuideSchema, SizeGuide } from "./validation/sizeGuide.schemas";

const SWATCH: Record<string, string> = {
    Black: "#1f1f1f",
    White: "#f5f5f5",
    "Heather Grey": "#9e9e9e",
    Grey: "#808080",
    Charcoal: "#36454f",
    Navy: "#1f2a44",
    "Forest Green": "#2e5339",
    Beige: "#d9c7a7",
    Olive: "#6b6b3a",
    Khaki: "#b5a26a",
    Sand: "#d8c8a8",
    "Sky Blue": "#8cc4e8",
    "Light Blue": "#b4d4ee",
    "Royal Blue": "#2455c3",
    "Midnight Blue": "#1d2951",
    "Light Wash": "#9db7d5",
    "Dark Wash": "#2d3e5c",
    Camel: "#c19a6b",
    Yellow: "#f2c230",
    Cream: "#f3ead3",
    Sage: "#9caf88",
    Pink: "#f2b8c6",
    Burgundy: "#7a1f32",
    Red: "#c0392b",
    Oatmeal: "#d8cdb8",
    Silver: "#c0c0c0",
    "Gold / Green": "#8a7a3c",
    "Silver / Blue": "#7f9cb5",
};

const LETTER_SIZES = ["XS", "S", "M", "L", "XL", "XXL"];
const WAIST_SIZES = ["30", "32", "34", "36"];
const EU_SIZES = ["38", "39", "40", "41", "42", "43", "44", "45", "46"];
const EU_SIZES_WOMEN = ["36", "37", "38", "39", "40", "41"];

interface OptionSpec {
    name: string;
    displayType: OptionDisplayType;
    values: string[];
}

interface ProductSpec {
    options: OptionSpec[];
    // Combinations that do not exist, as "Value / Value" in option order (e.g. "White / XS")
    skip?: string[];
    // Extra supply cost for variants containing one of these values (e.g. XXL costs more)
    surcharge?: Record<string, number>;
}

const color = (...values: string[]): OptionSpec => ({ name: "Color", displayType: "swatch", values });
const size = (values: string[], displayType: OptionDisplayType = "buttons"): OptionSpec => ({ name: "Size", displayType, values });

// Category option templates (PRODUCT-VARIANTS-PLAN-PART2.md Phase 1), built from the same constants as the
// products above so both spell every value the same way (checked at the end of seedCategoryTemplates).
// Values outside a template are allowed: the clothing waist sizes (30–36), the flip-flop sizes ("36-37") and
// the helmet sizes stay product-specific (the admin form marks them "not in template").
const CLOTHING_COLOURS = [
    "Black", "White", "Grey", "Heather Grey", "Charcoal", "Navy", "Cream", "Oatmeal", "Beige", "Sand", "Camel", "Khaki",
    "Olive", "Sage", "Forest Green", "Light Blue", "Sky Blue", "Royal Blue", "Light Wash", "Dark Wash", "Yellow", "Pink",
    "Red", "Burgundy",
];
const EU_SIZES_ALL = ["36", "37", ...EU_SIZES];

const TEMPLATES: Record<string, OptionSpec[]> = {
    Clothing: [color(...CLOTHING_COLOURS), size(LETTER_SIZES)],
    Footwear: [size(EU_SIZES_ALL)],
    Electronics: [color("Black", "White", "Silver", "Midnight Blue")],
    "Bags & Backpacks": [color("Black", "Grey", "Navy")],
    Sunglasses: [color("Black", "Gold / Green", "Silver / Blue")],
};

// Keyed by product name (seed.ts)
const SPECS: Record<string, ProductSpec> = {
    // Clothing
    "Classic Crewneck Sweatshirt": { options: [color("Black", "Heather Grey", "Navy", "Forest Green"), size(LETTER_SIZES)], surcharge: { XXL: 2 } },
    "Slim-Fit Chinos": { options: [color("Beige", "Navy", "Olive"), size(WAIST_SIZES)] },
    "Linen Button-Down Shirt": { options: [color("White", "Sky Blue", "Sand"), size(LETTER_SIZES.slice(1, 5))] },
    "Denim Jacket": { options: [color("Light Wash", "Dark Wash"), size(LETTER_SIZES.slice(1, 5))] },
    "Merino Wool Turtleneck": { options: [color("Black", "Camel", "Charcoal"), size(LETTER_SIZES.slice(1, 5))], skip: ["Camel / XL"] },
    "Waterproof Rain Jacket": { options: [color("Yellow", "Navy", "Black"), size(LETTER_SIZES.slice(1))], surcharge: { XXL: 3 } },
    "Tapered Jogger Pants": { options: [color("Black", "Grey"), size(LETTER_SIZES.slice(1, 5))] },
    "Graphic Print T-Shirt": { options: [color("White", "Black"), size(LETTER_SIZES)], skip: ["Black / XS"] },
    "Oversized Fleece Hoodie": { options: [color("Cream", "Black", "Sage"), size(LETTER_SIZES.slice(1, 5))] },
    "Slim-Fit Oxford Shirt": { options: [color("White", "Light Blue", "Pink"), size(LETTER_SIZES.slice(1, 5))], skip: ["Pink / XL"] },
    "Relaxed Cargo Trousers": { options: [color("Khaki", "Olive", "Black"), size(WAIST_SIZES)] },
    "Quilted Puffer Jacket": { options: [color("Black", "Navy", "Burgundy"), size(LETTER_SIZES.slice(1))], surcharge: { XXL: 3 } },
    "Performance Dry-Fit T-Shirt": { options: [color("Black", "Royal Blue", "Red", "White"), size(LETTER_SIZES)] },
    "Tailored Linen Blazer": { options: [color("Beige", "Navy"), size(LETTER_SIZES.slice(1, 5))] },
    "Cashmere Crew-Neck Jumper": { options: [color("Oatmeal", "Grey", "Navy"), size(LETTER_SIZES.slice(1, 4))] },
    // Footwear
    "Running Sneakers": { options: [size(EU_SIZES)] },
    "Leather Chelsea Boots": { options: [size(EU_SIZES.slice(1))] },
    "Canvas Slip-Ons": { options: [size(EU_SIZES)] },
    "Waterproof Hiking Boots": { options: [size(EU_SIZES.slice(1))] },
    "Leather Sandals": { options: [size(EU_SIZES.slice(0, 8))] },
    "Platform White Leather Sneakers": { options: [size(EU_SIZES_WOMEN)] },
    "Brown Leather Penny Loafers": { options: [size(EU_SIZES.slice(1))] },
    "Block-Heel Ankle Boots": { options: [size(EU_SIZES_WOMEN)] },
    "EVA Foam Flip Flops": { options: [size(["36-37", "38-39", "40-41", "42-43", "44-45"])] },
    "Suede Desert Boots": { options: [size(EU_SIZES.slice(1))] },
    // Color only / dropdown
    "Wireless Noise-Cancelling Headphones": { options: [color("Black", "Silver", "Midnight Blue")] },
    "30L Anti-Theft Laptop Backpack": { options: [color("Black", "Grey", "Navy")] },
    "Polarised Aviator Sunglasses": { options: [color("Gold / Green", "Silver / Blue", "Black")] },
    "MIPS Road Bike Helmet": { options: [size(["S (51-55 cm)", "M (54-58 cm)", "L (58-62 cm)"], "dropdown")] },
};

// Deterministic pseudo-random number in [0, 1) from a string (same seed data every run)
function hash01(text: string): number {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    // Final mix (murmur3 fmix32): without it, strings that differ only at the end ("…|42", "…|43")
    // get close values, and whole products end up sold out together.
    h ^= h >>> 16;
    h = Math.imul(h, 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
}

// Middle sizes sell most, so they get more stock
function sizeWeight(values: string[], value: string): number {
    const i = values.indexOf(value);
    const middle = (values.length - 1) / 2;
    return 1.4 - Math.min(0.8, Math.abs(i - middle) * 0.3);
}

// Short SKU part of a value: "42" -> "42", "36-37" -> "36-37", "S (51-55 cm)" -> "S",
// "Heather Grey" -> "HG", "Red" -> "RED", "Black" -> "BLC" (first letter + consonants)
function code(value: string): string {
    if (/^\d/.test(value)) return value.replace(/[^0-9-]/g, "");
    const text = value.replace(/\(.*\)/, "").trim();
    const words = text.split(/[\s/]+/).filter(Boolean);
    if (words.length > 1) return words.map((w) => w[0]).join("").toUpperCase();
    if (text.length <= 3) return text.toUpperCase();
    return (text[0] + text.slice(1).replace(/[aeiou]/gi, "")).slice(0, 3).toUpperCase();
}

const productCode = (p: Product) => `P${String(p.id).padStart(3, "0")}`;

function cartesian(options: OptionSpec[]): string[][] {
    return options.reduce<string[][]>((acc, o) => acc.flatMap((combo) => o.values.map((v) => [...combo, v])), [[]]);
}

async function seedProductOptions(product: Product, spec: ProductSpec): Promise<number> {
    // Options and values
    const valueIds = new Map<string, number>(); // "Color:Red" -> id
    const valueCodes = new Map<string, string>();
    for (const [position, o] of spec.options.entries()) {
        const option = await ProductOption.create({ productId: product.id, name: o.name, displayType: o.displayType, position });
        const values = await ProductOptionValue.bulkCreate(
            o.values.map((value, i) => ({ optionId: option.id, value, position: i, swatchHex: o.displayType === "swatch" ? (SWATCH[value] ?? null) : null })),
        );
        const usedCodes = new Set<string>();
        for (const v of values) {
            let c = code(v.value);
            while (usedCodes.has(c)) c += "X"; // keep SKUs unique when two values abbreviate the same
            usedCodes.add(c);
            valueIds.set(`${o.name}:${v.value}`, v.id);
            valueCodes.set(`${o.name}:${v.value}`, c);
        }
    }

    // Variants: every combination except the skipped ones
    const sizeOption = spec.options.find((o) => o.name === "Size");
    const combos = cartesian(spec.options).filter((combo) => !spec.skip?.includes(combo.join(" / ")));
    const base = (Number(product.stock) * 1.2) / combos.length;
    let created = 0;

    for (const [position, combo] of combos.entries()) {
        const keys = combo.map((value, i) => `${spec.options[i].name}:${value}`);
        const ids = keys.map((k) => valueIds.get(k)!);
        const label = combo.join(" / ");
        const r = hash01(`${product.name}|${label}`);

        // ~1 in 9 combinations sold out (never the first, so every product has something in stock)
        const soldOut = position > 0 && r < 0.11;
        const weight = sizeOption ? sizeWeight(sizeOption.values, combo[spec.options.indexOf(sizeOption)]) : 1;
        const stock = soldOut ? 0 : Math.max(1, Math.round(base * weight * (0.5 + r)));

        const extra = Object.entries(spec.surcharge ?? {}).reduce((sum, [value, amount]) => (combo.includes(value) ? sum + amount : sum), 0);
        const supplyPrice = extra > 0 ? Number(product.supplyPrice) + extra : null;

        const variant = await ProductVariant.create({
            productId: product.id,
            sku: [productCode(product), ...keys.map((k) => valueCodes.get(k))].join("-"),
            supplyPrice,
            finalPrice: effectivePrice(product, { supplyPrice }).finalPrice,
            stock,
            isDefault: position === 0,
            optionKey: variantOptionKey(ids),
            position,
        });
        await ProductVariantValue.bulkCreate(ids.map((optionValueId) => ({ variantId: variant.id, optionValueId })));
        created++;
    }
    return created;
}

// Creates the options and variants of all products and the product aggregates. Returns counts for the summary.
export async function seedVariants(products: Product[]): Promise<{ withOptions: number; variants: number }> {
    const unknown = Object.keys(SPECS).filter((name) => !products.some((p) => p.name === name));
    if (unknown.length) throw new Error(`seed-variants: no product named ${unknown.join(", ")}`);

    let withOptions = 0;
    let variants = 0;
    const simple: Product[] = [];
    for (const product of products) {
        const spec = SPECS[product.name];
        if (!spec) {
            simple.push(product);
            continue;
        }
        variants += await seedProductOptions(product, spec);
        withOptions++;
    }

    await ProductVariant.bulkCreate(
        simple.map((p) => ({
            productId: p.id,
            sku: productCode(p),
            finalPrice: effectivePrice(p, {}).finalPrice,
            stock: Number(p.stock),
            isDefault: true,
            optionKey: "",
        })),
    );
    variants += simple.length;

    await recomputeProductAggregates(products.map((p) => p.id));
    return { withOptions, variants };
}

// Creates the category option templates, then checks that every seeded product option / value that matches
// a template (case-insensitively) uses exactly the template's spelling, as a product saved by the admin would.
export async function seedCategoryTemplates(): Promise<{ categories: number; templates: number }> {
    let templates = 0;
    for (const [categoryName, specs] of Object.entries(TEMPLATES)) {
        const category = await ProductCategory.findOne({ where: { categoryName } });
        if (!category) throw new Error(`seed-variants: no category named ${categoryName}`);
        for (const [position, spec] of specs.entries()) {
            const template = await CategoryOptionTemplate.create({ categoryId: category.id, name: spec.name, displayType: spec.displayType, position });
            await CategoryOptionTemplateValue.bulkCreate(
                spec.values.map((value, i) => ({ templateId: template.id, value, position: i, swatchHex: spec.displayType === "swatch" ? (SWATCH[value] ?? null) : null })),
            );
            templates++;
        }
    }

    const options = await ProductOption.findAll({
        include: [
            { model: ProductOptionValue, as: "values" },
            { model: Product, attributes: ["name", "productCategoryId"], include: [{ model: ProductCategory, as: "ProductCategory", attributes: ["categoryName"] }] },
        ],
    });
    const mismatches: string[] = [];
    for (const option of options) {
        const product = (option as unknown as { Product: Product & { ProductCategory: ProductCategory } }).Product;
        const spec = TEMPLATES[product.ProductCategory.categoryName]?.find((t) => nameKey(t.name) === nameKey(option.name));
        if (!spec) continue;
        if (option.name !== spec.name) mismatches.push(`${product.name}: option "${option.name}" (template "${spec.name}")`);
        for (const v of option.values ?? []) {
            const match = spec.values.find((tv) => nameKey(tv) === nameKey(v.value));
            if (match !== undefined && match !== v.value) mismatches.push(`${product.name}: ${option.name} "${v.value}" (template "${match}")`);
        }
    }
    if (mismatches.length) throw new Error(`seed-variants: spelled differently from the category template:\n  ${mismatches.join("\n  ")}`);
    return { categories: Object.keys(TEMPLATES).length, templates };
}

// Size guides (PRODUCT-VARIANTS-PLAN-PART2.md Phase 3): Clothing (letter sizes) and Footwear (EU sizes of the
// template), and the trousers' own guide for their waist sizes (30–36), which the Clothing guide does not cover.
const SIZE_GUIDES: { categories: Record<string, SizeGuide>; products: Record<string, SizeGuide> } = {
    categories: {
        Clothing: {
            unit: "cm",
            columns: ["Size", "Chest", "Waist", "Hips", "Length"],
            rows: [
                ["XS", "82–87", "66–71", "84–89", "68"],
                ["S", "88–94", "72–78", "90–95", "70"],
                ["M", "95–101", "79–85", "96–101", "72"],
                ["L", "102–108", "86–93", "102–107", "74"],
                ["XL", "109–116", "94–102", "108–114", "76"],
                ["XXL", "117–124", "103–111", "115–121", "78"],
            ],
            note: "Body measurements. Measure around the fullest part of the chest and hips and the narrowest part of the waist. Between two sizes? Take the larger one.",
        },
        Footwear: {
            unit: null,
            columns: ["EU", "UK", "US men", "US women", "Foot length (cm)"],
            rows: [
                ["36", "3.5", "4.5", "6", "22.9"],
                ["37", "4", "5", "6.5", "23.5"],
                ["38", "5", "6", "7.5", "24.1"],
                ["39", "6", "7", "8.5", "24.8"],
                ["40", "6.5", "7.5", "9", "25.4"],
                ["41", "7.5", "8.5", "10", "26"],
                ["42", "8", "9", "10.5", "26.7"],
                ["43", "9", "10", "11.5", "27.3"],
                ["44", "9.5", "10.5", "12", "27.9"],
                ["45", "10.5", "11.5", "13", "28.6"],
                ["46", "11", "12", "13.5", "29.2"],
            ],
            note: "Stand on a sheet of paper, mark your heel and longest toe and measure the distance. Use the size whose foot length is equal or slightly longer.",
        },
    },
    products: {},
};
const TROUSERS_GUIDE: SizeGuide = {
    unit: "cm",
    columns: ["Waist size", "Waist", "Hips", "Inside leg"],
    rows: [
        ["30", "76", "94", "81"],
        ["32", "81", "99", "81"],
        ["34", "86", "104", "82"],
        ["36", "91", "109", "82"],
    ],
    note: "The waist size is the waist in inches. Measure around your natural waistline, where you usually wear your trousers.",
};
SIZE_GUIDES.products["Slim-Fit Chinos"] = TROUSERS_GUIDE;
SIZE_GUIDES.products["Relaxed Cargo Trousers"] = TROUSERS_GUIDE;

// Writes the guides above (validated with the API's schema, so the seed cannot store what the admin could not)
export async function seedSizeGuides(): Promise<{ categories: number; products: number }> {
    for (const [categoryName, guide] of Object.entries(SIZE_GUIDES.categories)) {
        const [updated] = await ProductCategory.update({ sizeGuide: sizeGuideSchema.parse(guide) }, { where: { categoryName } });
        if (updated !== 1) throw new Error(`seed-variants: no category named ${categoryName}`);
    }
    for (const [name, guide] of Object.entries(SIZE_GUIDES.products)) {
        const [updated] = await Product.update({ sizeGuide: sizeGuideSchema.parse(guide) }, { where: { name } });
        if (updated !== 1) throw new Error(`seed-variants: no product named ${name}`);
    }
    return { categories: Object.keys(SIZE_GUIDES.categories).length, products: Object.keys(SIZE_GUIDES.products).length };
}

// ── Order and cart lines ─────────────────────────────────────────────────────────────────────────
// seed.ts writes its order and cart lines by product. These pick a variant for each line (rotating
// through a product's variants, so orders show different sizes and colours) and add the variant id and
// the snapshots a real checkout stores.
//   orderLines: a variant whose price equals the line's priceAtPurchase (the seeded order totals are sums
//               of the products' base prices, so surcharged variants such as XXL are not picked)
//   cartLines:  an active variant with enough stock for the line
interface SeedOrderLine {
    orderId: number;
    productId: number;
    priceAtPurchase: number | string;
    quantity: number;
}
interface SeedCartLine {
    cartId: number;
    productId: number;
    quantity: number;
}

export async function variantPicker() {
    const all = await ProductVariant.findAll({ where: { archivedAt: null }, attributes: ["id"], order: [["id", "ASC"]] });
    const details = await loadVariantDetails(all.map((v) => v.id));
    const byProduct = new Map<number, VariantDetails[]>();
    for (const d of [...details.values()].sort((a, b) => a.variantId - b.variantId)) {
        byProduct.set(d.productId, [...(byProduct.get(d.productId) ?? []), d]);
    }
    const turn = new Map<number, number>();

    const pick = (productId: number, fits: (d: VariantDetails) => boolean, what: string): VariantDetails => {
        const candidates = (byProduct.get(productId) ?? []).filter(fits);
        if (candidates.length === 0) throw new Error(`seed-variants: no variant of product ${productId} for ${what}`);
        const i = turn.get(productId) ?? 0;
        turn.set(productId, i + 1);
        return candidates[i % candidates.length];
    };

    return {
        orderLines: (rows: SeedOrderLine[]) =>
            rows.map((r) => {
                const cents = Math.round(Number(r.priceAtPurchase) * 100);
                const v = pick(r.productId, (d) => Math.round(d.price * 100) === cents, `price ${r.priceAtPurchase}`);
                return {
                    ...r,
                    variantId: v.variantId,
                    priceAtPurchase: v.price,
                    productName: v.name,
                    variantLabel: v.variantLabel,
                    sku: v.sku,
                    imageUrl: v.imageUrl,
                    supplyPriceAtPurchase: v.supplyPrice,
                };
            }),
        cartLines: (rows: SeedCartLine[]) =>
            rows.map((r) => ({ ...r, variantId: pick(r.productId, (d) => d.isActive && d.stock >= r.quantity, `${r.quantity} in stock`).variantId })),
    };
}
