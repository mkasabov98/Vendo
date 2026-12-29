import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
    Object.assign(process.env, { DB_HOST: "127.0.0.1", DB_PORT: "1", DB_NAME: "test", DB_USER: "test", DB_PASSWORD: "test" });
});

import { createProductSchema, updateProductSchema } from "./product.schemas";

const base = { name: "T-shirt", description: "Cotton tee", productCategoryId: 2, supplyPrice: 10, margin: 100 };
const options = [
    { name: "Color", displayType: "swatch", values: [{ value: "Red", swatchHex: "#c0392b" }, { value: "Blue" }] },
    { name: "Size", values: [{ value: "M" }, { value: "L" }] },
];
const variant = (values: Record<string, string>, extra: object = {}) => ({ values, stock: 3, ...extra });

const problems = (body: unknown, schema = createProductSchema) => {
    const result = schema.safeParse(body);
    return result.success ? [] : result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
};

describe("product document validation", () => {
    it("accepts the pre-variants form (stock, no options)", () => {
        expect(problems({ ...base, stock: 5, imageUrl: "", isActive: true })).toEqual([]);
    });

    it("accepts options with one variant per combination, names in any case", () => {
        expect(
            problems({
                ...base,
                options,
                variants: [
                    variant({ Color: "Red", Size: "M" }, { sku: "TSH-RED-M", supplyPrice: "12.00", stockBefore: 3 }),
                    variant({ color: "blue", SIZE: "l" }, { sku: "", margin: null, isActive: false }),
                ],
            }),
        ).toEqual([]);
    });

    it("rejects Color and Colour as two options of one product", () => {
        const two = [{ name: "Color", values: [{ value: "Red" }] }, { name: "Colour", values: [{ value: "Blue" }] }];
        expect(problems({ ...base, options: two, variants: [variant({ Color: "Red", Colour: "Blue" })] })).toEqual(['options.1.name: "Colour" is used twice']);
    });

    it("accepts a product without options as one variant with no values", () => {
        expect(problems({ ...base, options: [], variants: [variant({}, { sku: "MUG-1" })] })).toEqual([]);
    });

    it("requires options and variants together, and no product stock with them", () => {
        expect(problems({ ...base, options })).toEqual(["variants: options and variants must be sent together"]);
        expect(problems({ ...base, stock: 3, options: [], variants: [variant({})] })).toEqual(["stock: is set per variant when variants are sent"]);
    });

    it("rejects duplicate option names and values, ignoring case and spaces", () => {
        expect(
            problems({
                ...base,
                options: [
                    { name: "Size", values: [{ value: "M" }, { value: " m " }] },
                    { name: "size ", values: [{ value: "L" }] },
                ],
                variants: [variant({ Size: "M" })],
            }),
        ).toEqual(['options.0.values.1.value: "m" is used twice in Size', 'options.1.name: "size" is used twice']); // names are trimmed first
    });

    it("rejects a variant without a value of every option, with an unknown value, or twice", () => {
        expect(problems({ ...base, options, variants: [variant({ Color: "Red" })] })).toEqual([
            "variants.0.values: must have exactly one value of each option (Color, Size)",
        ]);
        expect(problems({ ...base, options, variants: [variant({ Color: "Green", Size: "M" })] })).toEqual([
            'variants.0.values: "Green" is not a value of that option',
        ]);
        expect(problems({ ...base, options, variants: [variant({ Color: "Red", Size: "M" }), variant({ size: "m", color: "RED" })] })).toEqual([
            "variants.1.values: this combination is used twice",
        ]);
    });

    it("rejects more than one variant without options, and the same SKU twice", () => {
        expect(problems({ ...base, options: [], variants: [variant({}), variant({})] })).toEqual(
            expect.arrayContaining(["variants: a product without options has exactly one variant"]),
        );
        expect(
            problems({ ...base, options, variants: [variant({ Color: "Red", Size: "M" }, { sku: "A-1" }), variant({ Color: "Red", Size: "L" }, { sku: "a-1" })] }),
        ).toEqual(['variants.1.sku: "a-1" is used twice']);
    });

    it("enforces the limits and the field formats", () => {
        const four = ["A", "B", "C", "D"].map((name) => ({ name, values: [{ value: "x" }] }));
        expect(problems({ ...base, options: four, variants: [variant({ A: "x", B: "x", C: "x", D: "x" })] })).toContain("options: Too big: expected array to have <=3 items");
        expect(problems({ ...base, options: [{ name: "Color", values: [{ value: "Red", swatchHex: "red" }] }], variants: [variant({ Color: "Red" })] })).toEqual([
            "options.0.values.0.swatchHex: must be a colour like #c0392b",
        ]);
        expect(problems({ ...base, options: [], variants: [variant({}, { sku: "has space" })] })).toEqual([
            "variants.0.sku: may only contain letters, digits, '.', '_' and '-' (max 64)",
        ]);
        expect(problems({ ...base, options: [{ name: "Size", values: [] }], variants: [variant({ Size: "M" })] })).toContain(
            "options.0.values: needs at least one value",
        );
    });

    it("rejects server-controlled fields", () => {
        expect(problems({ ...base, stock: 1, finalPrice: 1 })).toHaveLength(1);
        expect(problems({ hasOptions: true }, updateProductSchema)).toHaveLength(1);
        expect(problems({ options: [], variants: [variant({}, { finalPrice: 5 })] }, updateProductSchema)).toHaveLength(1);
    });

    it("update: any subset of fields", () => {
        expect(problems({ name: "New name" }, updateProductSchema)).toEqual([]);
        expect(problems({ margin: 50, options, variants: [variant({ Color: "Red", Size: "M" })] }, updateProductSchema)).toEqual([]);
    });
});
