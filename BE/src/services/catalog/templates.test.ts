import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
    Object.assign(process.env, { DB_HOST: "127.0.0.1", DB_PORT: "1", DB_NAME: "test", DB_USER: "test", DB_PASSWORD: "test" });
});

import { applyTemplateSpelling, TemplateView } from "./templates";
import { optionTemplatesSchema } from "../../validation/category.schemas";

const templates: TemplateView[] = [
    {
        name: "Color",
        displayType: "swatch",
        position: 0,
        values: [
            { value: "Heather Grey", swatchHex: "#9e9e9e", position: 0 },
            { value: "Red", swatchHex: "#c0392b", position: 1 },
        ],
    },
    { name: "Size", displayType: "buttons", position: 1, values: ["S", "M", "XXL"].map((value, position) => ({ value, swatchHex: null, position })) },
];

describe("applyTemplateSpelling", () => {
    it("stores matching option names and values with the template's spelling", () => {
        const [size] = applyTemplateSpelling([{ name: " size ", values: [{ value: "m" }, { value: "xxl" }] }], templates);
        expect(size).toEqual({ name: "Size", values: [{ value: "M", swatchHex: null }, { value: "XXL", swatchHex: null }] });
    });

    it("matches after trimming and collapsing spaces, and fills in the template colour only when none was sent", () => {
        const [colour] = applyTemplateSpelling(
            [{ name: "COLOR", values: [{ value: "heather   grey", swatchHex: null }, { value: "red", swatchHex: "#ff0000" }] }],
            templates,
        );
        expect(colour.values).toEqual([
            { value: "Heather Grey", swatchHex: "#9e9e9e" },
            { value: "Red", swatchHex: "#ff0000" },
        ]);
    });

    it("keeps values and options that are not in the template, and every other field", () => {
        const input = [
            { id: 4, name: "size", displayType: "dropdown" as const, values: [{ id: 9, value: "32", imageUrl: "https://x.test/a.jpg" }, { value: "s" }] },
            { name: "Material", values: [{ value: "cotton" }] },
        ];
        const [size, material] = applyTemplateSpelling(input, templates);
        expect(size).toEqual({ id: 4, name: "Size", displayType: "dropdown", values: [{ id: 9, value: "32", imageUrl: "https://x.test/a.jpg" }, { value: "S", swatchHex: null }] });
        expect(material).toBe(input[1]);
    });

    it("treats Colour and Color as one option name", () => {
        const [colour] = applyTemplateSpelling([{ name: "colour", values: [{ value: "red" }] }], templates);
        expect(colour).toEqual({ name: "Color", values: [{ value: "Red", swatchHex: "#c0392b" }] });
        expect(optionTemplatesSchema.safeParse({ options: [{ name: "Color", values: [{ value: "a" }] }, { name: "Colours", values: [{ value: "b" }] }] }).success).toBe(false);
    });

    it("returns the options unchanged when the category has no templates", () => {
        const input = [{ name: "size", values: [{ value: "m" }] }];
        expect(applyTemplateSpelling(input, [])).toBe(input);
    });
});

describe("option templates validation", () => {
    const problems = (body: unknown) => {
        const result = optionTemplatesSchema.safeParse(body);
        return result.success ? [] : result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
    };

    it("accepts a list of options (and an empty list)", () => {
        expect(problems({ options: [{ name: "Color", displayType: "swatch", values: [{ value: "Red", swatchHex: "#c0392b" }, { value: "Navy" }] }] })).toEqual([]);
        expect(problems({ options: [] })).toEqual([]);
    });

    it("rejects duplicate names and values (case-insensitive), limits and bad colours", () => {
        expect(problems({ options: [{ name: "Size", values: [{ value: "M" }] }, { name: " size", values: [{ value: "L" }] }] })).toEqual(['options.1.name: "size" is used twice']);
        expect(problems({ options: [{ name: "Size", values: [{ value: "M" }, { value: "m " }] }] })).toEqual(['options.0.values.1.value: "m" is used twice in Size']);
        expect(problems({ options: [1, 2, 3, 4].map((n) => ({ name: `O${n}`, values: [{ value: "a" }] })) })).toHaveLength(1);
        expect(problems({ options: [{ name: "Size", values: Array.from({ length: 31 }, (_, i) => ({ value: `v${i}` })) }] })).toHaveLength(1);
        expect(problems({ options: [{ name: "Size", values: [] }] })).toEqual(["options.0.values: needs at least one value"]);
        expect(problems({ options: [{ name: "Color", values: [{ value: "Red", swatchHex: "red" }] }] })).toEqual(["options.0.values.0.swatchHex: must be a colour like #c0392b"]);
        expect(problems({ options: [{ name: "Color", values: [{ value: "Red", id: 3 }] }] })).toHaveLength(1); // strict: no ids
        expect(problems({ options: [{ name: "Color", displayType: "grid", values: [{ value: "Red" }] }] })).toHaveLength(1);
    });
});
