import { describe, expect, it } from "vitest";
import { computeFinalPrice, effectivePrice, nameKey, normaliseName, resolveVariantImage, sameName, variantLabel, variantOptionKey } from "./pricing";

describe("computeFinalPrice", () => {
    it("applies the margin and rounds half-up to the cent", () => {
        expect(computeFinalPrice(18, 120)).toBe(39.6);
        expect(computeFinalPrice("80.00", "50.00")).toBe(120);
        expect(computeFinalPrice(10, 0)).toBe(10);
    });

    it("is exact where float arithmetic is not", () => {
        // 19.99 × 1.355 = 27.08645 -> 27.09 (the float product is 27.086449999…)
        expect(computeFinalPrice(19.99, 35.5)).toBe(27.09);
        expect(computeFinalPrice("0.01", "50")).toBe(0.02); // 0.015 -> 0.02
        // Largest inputs the columns allow: still exact (integer maths stays below 2^53)
        expect(computeFinalPrice("99999999.99", "999.99")).toBe(1099989999.89);
    });
});

describe("effectivePrice", () => {
    const product = { supplyPrice: "10.00", margin: "100.00" };

    it("inherits the product's supply price and margin", () => {
        expect(effectivePrice(product, {})).toEqual({ supplyPrice: 10, margin: 100, finalPrice: 20 });
        expect(effectivePrice(product, { supplyPrice: null, margin: null }).finalPrice).toBe(20);
    });

    it("uses the variant's overrides where set", () => {
        expect(effectivePrice(product, { supplyPrice: "12.00" })).toEqual({ supplyPrice: 12, margin: 100, finalPrice: 24 });
        expect(effectivePrice(product, { margin: 50 }).finalPrice).toBe(15);
        expect(effectivePrice(product, { supplyPrice: 0.5, margin: 0 }).finalPrice).toBe(0.5); // 0 is an override, not "unset"
    });
});

describe("variantOptionKey", () => {
    it("does not depend on the order of the values", () => {
        expect(variantOptionKey([20, 10])).toBe("10-20");
        expect(variantOptionKey([10, 20])).toBe("10-20");
    });

    it("sorts numerically and ignores duplicates", () => {
        expect(variantOptionKey([100, 9, 9])).toBe("9-100");
    });

    it("is empty for the default variant", () => {
        expect(variantOptionKey([])).toBe("");
    });
});

describe("variantLabel", () => {
    it("lists the values in the order of the options", () => {
        expect(
            variantLabel([
                { optionName: "Size", optionPosition: 1, value: "M" },
                { optionName: "Color", optionPosition: 0, value: "Red" },
            ]),
        ).toBe("Red / M");
    });

    it("is null without options", () => {
        expect(variantLabel([])).toBeNull();
    });
});

describe("names", () => {
    it("trims and collapses whitespace, keeping the casing", () => {
        expect(normaliseName("  Extra   Large ")).toBe("Extra Large");
    });

    it("compares case-insensitively", () => {
        expect(sameName("size", " Size ")).toBe(true);
        expect(sameName("Size", "Sizes")).toBe(false);
        expect(nameKey("Navy  Blue")).toBe("navy blue");
    });
});

describe("resolveVariantImage", () => {
    it("prefers the variant's own image, then the first value with one, then the product's", () => {
        const values = [
            { optionPosition: 1, imageUrl: "size.jpg" },
            { optionPosition: 0, imageUrl: "red.jpg" },
        ];
        expect(resolveVariantImage("own.jpg", values, "product.jpg")).toBe("own.jpg");
        expect(resolveVariantImage(null, values, "product.jpg")).toBe("red.jpg");
        expect(resolveVariantImage(null, [{ optionPosition: 0, imageUrl: null }], "product.jpg")).toBe("product.jpg");
        expect(resolveVariantImage(null, [], "product.jpg")).toBe("product.jpg");
    });
});
