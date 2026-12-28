import { productOption, productVariant } from "../../storefront/models/products.models";
import { choose, findVariant, firstMissingOption, imageOfSelection, initialSelection, valueState } from "./variant-selection";

// Color: Red (1, has an image), Blue (2)   Size: M (10), L (11), XL (12)
// Variants: Red/M (stock 3), Red/L (0), Blue/M (5), Blue/XL (2)   -> Red/XL and Blue/L do not exist
const options: productOption[] = [
    {
        id: 100,
        name: "Color",
        displayType: "swatch",
        position: 0,
        values: [
            { id: 1, value: "Red", swatchHex: "#c0392b", imageUrl: "red.jpg", position: 0 },
            { id: 2, value: "Blue", swatchHex: "#2e86c1", imageUrl: null, position: 1 },
        ],
    },
    {
        id: 200,
        name: "Size",
        displayType: "buttons",
        position: 1,
        values: [
            { id: 10, value: "M", swatchHex: null, imageUrl: null, position: 0 },
            { id: 11, value: "L", swatchHex: null, imageUrl: null, position: 1 },
            { id: 12, value: "XL", swatchHex: null, imageUrl: null, position: 2 },
        ],
    },
];
const variant = (id: number, valueIds: number[], stock: number): productVariant => ({
    id,
    sku: null,
    price: 20,
    stock,
    imageUrl: "x.jpg",
    label: null,
    optionValueIds: valueIds,
    isActive: true,
    isDefault: false,
});
const variants = [variant(501, [1, 10], 3), variant(502, [1, 11], 0), variant(503, [2, 10], 5), variant(504, [2, 12], 2)];

describe("variant selection", () => {
    it("finds the variant only when every option is chosen", () => {
        expect(findVariant(options, variants, { 100: 1 })).toBeNull();
        expect(findVariant(options, variants, { 100: 1, 200: 10 })?.id).toBe(501);
        expect(findVariant(options, variants, { 100: 1, 200: 12 })).toBeNull(); // Red/XL does not exist
    });

    it("a product without options has its one variant selected", () => {
        const only = variant(9, [], 4);
        expect(findVariant([], [only], {})?.id).toBe(9);
    });

    it("tells available, sold-out and unavailable values apart, given the other choices", () => {
        // nothing chosen: every value exists somewhere
        expect(valueState(options, variants, {}, 200, 11)).toBe("soldOut"); // only Red/L, stock 0
        expect(valueState(options, variants, {}, 200, 10)).toBe("available");
        // Red chosen
        expect(valueState(options, variants, { 100: 1 }, 200, 10)).toBe("available");
        expect(valueState(options, variants, { 100: 1 }, 200, 11)).toBe("soldOut");
        expect(valueState(options, variants, { 100: 1 }, 200, 12)).toBe("unavailable");
        // the option's own current value does not restrict its alternatives
        expect(valueState(options, variants, { 100: 1, 200: 10 }, 100, 2)).toBe("available");
        expect(valueState(options, variants, { 100: 2, 200: 12 }, 100, 1)).toBe("unavailable");
    });

    it("choosing a value unselects other values it cannot be combined with", () => {
        expect(choose(options, variants, { 200: 12 }, 100, 1)).toEqual({ 100: 1 }); // XL dropped: no Red/XL
        expect(choose(options, variants, { 200: 10 }, 100, 2)).toEqual({ 100: 2, 200: 10 }); // Blue/M exists
    });

    it("opens on the variant from the URL, else pre-chooses only single-value options", () => {
        expect(initialSelection(options, variants, 503)).toEqual({ 100: 2, 200: 10 });
        expect(initialSelection(options, variants, 999)).toEqual({}); // unknown / inactive variant
        const single: productOption[] = [{ ...options[0], values: [options[0].values[0]] }, options[1]];
        expect(initialSelection(single, variants, null)).toEqual({ 100: 1 });
    });

    it("names the first option still to choose, and the image of a chosen colour", () => {
        expect(firstMissingOption(options, { 100: 1 })?.name).toBe("Size");
        expect(firstMissingOption(options, { 100: 1, 200: 10 })).toBeNull();
        expect(imageOfSelection(options, { 100: 1 })).toBe("red.jpg");
        expect(imageOfSelection(options, { 100: 2 })).toBeNull();
    });
});
