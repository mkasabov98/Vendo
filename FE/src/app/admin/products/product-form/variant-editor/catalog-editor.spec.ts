import { AdminProductDocument } from "../../../models/admin-products.models";
import { CatalogEditor, COMMON_COLOUR_TEMPLATE, finalPrice, optionKey, skuCode, suggestDisplayType } from "./catalog-editor";
import { OptionTemplate } from "../../../models/admin-categories.models";

const defaults = { supplyPrice: 10, margin: 100 };

function tshirt(): AdminProductDocument {
    return {
        id: 7,
        name: "Basic Tee",
        description: "",
        supplyPrice: 10,
        margin: 100,
        finalPrice: 20,
        imageUrl: "",
        stock: 8,
        starReview: null,
        reviewsCount: 0,
        isActive: true,
        createdAt: "",
        updatedAt: "",
        productCategoryId: 2,
        ProductCategory: { id: 2, categoryName: "Clothing", isActive: true },
        sizeGuide: null,
        options: [
            { id: 1, name: "Color", displayType: "swatch", position: 0, values: [{ id: 20, value: "Red", swatchHex: "#c0392b", imageUrl: "red.jpg", position: 0 }, { id: 21, value: "Blue", swatchHex: "#2e86c1", imageUrl: null, position: 1 }] },
            { id: 2, name: "Size", displayType: "buttons", position: 1, values: [{ id: 11, value: "M", swatchHex: null, imageUrl: null, position: 0 }, { id: 12, value: "L", swatchHex: null, imageUrl: null, position: 1 }] },
        ],
        variants: [
            { id: 102, sku: "TEE-RED-M", price: 20, stock: 5, imageUrl: "", ownImageUrl: null, label: "Red / M", optionValueIds: [11, 20], isActive: true, isDefault: true, supplyPrice: null, margin: null },
            { id: 103, sku: null, price: 24, stock: 3, imageUrl: "", ownImageUrl: "own.jpg", label: "Red / L", optionValueIds: [12, 20], isActive: true, isDefault: false, supplyPrice: 12, margin: null },
            { id: 104, sku: "TEE-BLU-M", price: 20, stock: 0, imageUrl: "", ownImageUrl: null, label: "Blue / M", optionValueIds: [11, 21], isActive: false, isDefault: false, supplyPrice: null, margin: null },
        ],
    };
}

describe("CatalogEditor", () => {
    it("loads a product: one row per combination, unsold combinations unticked", () => {
        const e = CatalogEditor.fromProduct(tshirt());
        expect(e.rows.length).toBe(4);
        expect(e.rows.map((r) => [e.label(r), r.include, r.id ?? null])).toEqual([
            ["Red / M", true, 102],
            ["Red / L", true, 103],
            ["Blue / M", true, 104],
            ["Blue / L", false, null],
        ]);
        const redL = e.rows[1];
        expect([redL.supplyPrice, redL.stock, redL.stockBefore, redL.imageUrl, redL.sku]).toEqual([12, 3, 3, "own.jpg", ""]);
    });

    it("builds the request: ids, values by name, stockBefore, only ticked rows", () => {
        const e = CatalogEditor.fromProduct(tshirt());
        expect(e.payloadOptions()[0]).toEqual({
            id: 1,
            name: "Color",
            displayType: "swatch",
            values: [
                { id: 20, value: "Red", swatchHex: "#c0392b", imageUrl: "red.jpg" },
                { id: 21, value: "Blue", swatchHex: "#2e86c1", imageUrl: null },
            ],
        });
        const variants = e.payloadVariants();
        expect(variants.length).toBe(3);
        expect(variants[1]).toEqual({ id: 103, values: { Color: "Red", Size: "L" }, sku: null, supplyPrice: 12, margin: null, stock: 3, stockBefore: 3, imageUrl: "own.jpg", isActive: true });
    });

    it("keeps a row's data when its value is renamed, and sends the new name", () => {
        const e = CatalogEditor.fromProduct(tshirt());
        e.options[0].values[1].value = "Navy";
        e.regenerate();
        const navyM = e.rows.find((r) => e.label(r) === "Navy / M")!;
        expect(navyM.id).toBe(104);
        expect(e.payloadVariants().find((v) => v.id === 104)!.values).toEqual({ Color: "Navy", Size: "M" });
    });

    it("adding values adds rows; removing a value drops its rows; an option without values does not wipe the grid", () => {
        const e = CatalogEditor.fromProduct(tshirt());
        e.addValues(e.options[1], " xl , XL, m, ");
        expect(e.options[1].values.map((v) => v.value)).toEqual(["M", "L", "xl"]); // duplicates (any case) ignored
        expect(e.rows.length).toBe(6);
        e.addOption("Fit");
        expect(e.rows.length).toBe(6);
        e.removeValue(e.options[0], e.options[0].values[0].uid); // Red
        expect(e.rows.map((r) => e.label(r))).toEqual(["Blue / M", "Blue / L", "Blue / xl"]);
    });

    it("copy: same options and values, no ids, SKUs or stock history", () => {
        const e = CatalogEditor.fromProduct(tshirt(), true);
        expect(e.payloadOptions().every((o) => o.id === undefined && o.values.every((v) => v.id === undefined))).toBeTrue();
        expect(e.payloadVariants().every((v) => v.id === undefined && v.stockBefore === undefined && v.sku === null)).toBeTrue();
    });

    it("bulk actions apply to the selected, ticked rows", () => {
        const e = CatalogEditor.fromProduct(tshirt());
        const m = e.options[1].values[0];
        e.selectWithValue(m.uid); // Red/M, Blue/M
        e.setStock(9);
        e.setSupplyPrice(11);
        expect(e.rows.map((r) => [e.label(r), r.stock, r.supplyPrice])).toEqual([
            ["Red / M", 9, 11],
            ["Red / L", 3, 12],
            ["Blue / M", 9, 11],
            ["Blue / L", 0, null],
        ]);
        e.selectAll(true);
        e.addStock(-5);
        expect(e.rows.map((r) => r.stock)).toEqual([4, 0, 4, 0]); // never below 0; unticked row untouched
        expect(e.totalStock).toBe(4); // Blue / M is inactive
    });

    it("generates unique SKUs only where empty", () => {
        const e = CatalogEditor.fromProduct(tshirt());
        e.rows[3].include = true;
        expect(e.generateSkus("Basic Tee")).toBe(2);
        expect(e.rows.map((r) => r.sku)).toEqual(["TEE-RED-M", "BT-RED-L", "TEE-BLU-M", "BT-BL-L"]);
    });

    it("reports problems: duplicate names, no values, nothing ticked, SKUs, prices", () => {
        const e = new CatalogEditor();
        const size = e.addOption("Size");
        e.addOption(" size ");
        expect(e.problems(defaults)).toEqual(jasmine.arrayContaining(['The option "size" is used twice.', "size needs at least one value."]));

        const ok = CatalogEditor.fromProduct(tshirt());
        expect(ok.problems(defaults)).toEqual([]);
        ok.rows[0].sku = "bad sku";
        ok.rows[2].sku = "TEE-RED-L";
        ok.rows[1].sku = "tee-red-l";
        ok.rows[1].supplyPrice = 99999999;
        expect(ok.problems(defaults)).toEqual([
            'Red / M: the SKU may only contain letters, digits, ".", "_" and "-".',
            "Red / L: the price would be above $99,999,999.99.",
            "The SKU TEE-RED-L is used twice.",
        ]);
        ok.rows.forEach((r) => (r.include = false));
        expect(ok.problems(defaults)).toContain("Tick at least one combination.");
        expect(size.values.length).toBe(0);
    });

    it("after a stock conflict: keep the admin's value or take the current one", () => {
        const e = CatalogEditor.fromProduct(tshirt());
        e.rows[0].stock = 10;
        e.applyCurrentStock([{ id: 102, stock: 3 }], false);
        expect([e.rows[0].stock, e.rows[0].stockBefore]).toEqual([10, 3]);
        e.applyCurrentStock([{ id: 102, stock: 2 }], true);
        expect([e.rows[0].stock, e.rows[0].stockBefore]).toEqual([2, 2]);
    });
});

describe("catalog helpers", () => {
    it("prices like the backend", () => {
        expect(finalPrice(19.99, 35.5)).toBe(27.09);
        expect(finalPrice(18, 120)).toBe(39.6);
    });

    it("suggests a display type", () => {
        expect(suggestDisplayType("Colour", ["Red"])).toBe("swatch");
        expect(suggestDisplayType("Size", ["S", "M", "L"])).toBe("buttons");
        expect(suggestDisplayType("Size", ["S (51-55 cm)"])).toBe("dropdown");
        expect(suggestDisplayType("Size", ["36", "37", "38", "39", "40", "41", "42", "43", "44"])).toBe("dropdown");
    });

    it("makes SKU codes", () => {
        expect([skuCode("Heather Grey"), skuCode("Red"), skuCode("Black"), skuCode("42"), skuCode("S (51-55 cm)")]).toEqual(["HG", "RED", "BLC", "42", "S"]);
    });
});

describe("CatalogEditor with category templates (PART2 Phase 1)", () => {
    const templates: OptionTemplate[] = [
        { name: "Color", displayType: "swatch", position: 0, values: [{ value: "Red", swatchHex: "#c0392b", position: 0 }, { value: "Blue", swatchHex: null, position: 1 }, { value: "Heather Grey", swatchHex: "#9e9e9e", position: 2 }] },
        { name: "Size", displayType: "buttons", position: 1, values: ["S", "M", "L"].map((value, position) => ({ value, swatchHex: null, position })) },
    ];

    it("pre-fills a new product with the template's options and no values chosen", () => {
        const e = CatalogEditor.fromTemplates(templates, false);
        expect(e.options.map((o) => [o.name, o.displayType, o.displayTypeTouched, o.values.length])).toEqual([["Color", "swatch", true, 0], ["Size", "buttons", true, 0]]);
        expect(e.rows.length).toBe(0);
        expect(e.missingTemplateValues(e.options[0], templates).length).toBe(3);
    });

    it("the templates dialog loads every value, with the template colour or a starting one", () => {
        const e = CatalogEditor.fromTemplates(templates, true);
        expect(e.options[0].values.map((v) => [v.value, v.swatchHex])).toEqual([["Red", "#c0392b"], ["Blue", "#2e86c1"], ["Heather Grey", "#9e9e9e"]]);
        expect(e.rows.length).toBe(9);
    });

    it("the palette toggles values and keeps them in template order, own values after", () => {
        const e = CatalogEditor.fromTemplates(templates, false);
        const [color, size] = e.options;
        e.toggleTemplateValue(size, templates[1].values[2], templates); // L
        e.addValues(size, "XL-Tall");
        e.toggleTemplateValue(size, templates[1].values[0], templates); // S
        expect(size.values.map((v) => v.value)).toEqual(["S", "L", "XL-Tall"]);
        e.toggleTemplateValue(color, templates[0].values[1], templates); // Blue
        expect(e.rows.map((r) => e.label(r))).toEqual(["Blue / S", "Blue / L", "Blue / XL-Tall"]);
        e.toggleTemplateValue(size, templates[1].values[2], templates); // L off
        expect(size.values.map((v) => v.value)).toEqual(["S", "XL-Tall"]);
        expect(e.valuesNotInTemplate(size, templates).map((v) => v.value)).toEqual(["XL-Tall"]);
        e.removeTemplateValues(size, templates); // "None" keeps own values
        expect(size.values.map((v) => v.value)).toEqual(["XL-Tall"]);
    });

    it("toggling keeps the data of existing rows", () => {
        const e = CatalogEditor.fromProduct(tshirt()); // Color Red/Blue × Size M/L
        const redM = e.rows.find((r) => e.label(r) === "Red / M")!;
        redM.stock = 42;
        e.toggleTemplateValue(e.options[1], templates[1].values[0], templates); // + S
        expect(e.options[1].values.map((v) => v.value)).toEqual(["S", "M", "L"]);
        expect(e.rows.find((r) => e.label(r) === "Red / M")!.stock).toBe(42);
        const redS = e.rows.find((r) => e.label(r) === "Red / S")!;
        expect([redS.include, redS.stock, redS.id]).toEqual([true, 0, undefined]);
    });

    it("load from category adds missing options without values (grid unchanged), and takes the template spelling", () => {
        const e = new CatalogEditor();
        const size = e.addOption("size");
        e.addValues(size, "m, 32");
        expect(e.missingTemplateOptions(templates)).toEqual(["Color"]);
        const rows = e.rows.map((r) => r.key);
        expect(e.applyTemplate(templates)).toEqual({ optionsAdded: ["Color"] });
        expect(e.options.map((o) => [o.name, o.values.length])).toEqual([["Size", 2], ["Color", 0]]);
        expect(size.values.map((v) => v.value)).toEqual(["M", "32"]);
        expect(e.rows.map((r) => r.key)).toEqual(rows);
        expect(e.missingTemplateOptions(templates)).toEqual([]);

        const full = new CatalogEditor();
        for (const name of ["A", "B", "C"]) full.addValues(full.addOption(name), "x");
        expect(full.missingTemplateOptions(templates)).toEqual([]);
        expect(full.applyTemplate(templates).optionsAdded).toEqual([]);
    });

    it("matches Colour to the Color template, and offers common colours when there is no colour template", () => {
        const e = new CatalogEditor();
        const colour = e.addOption("Colour");
        expect(e.templateOf(colour, templates)?.name).toBe("Color");
        expect(optionKey("Colours")).toBe("color");
        e.applyTemplate(templates);
        expect(e.options.map((o) => o.name)).toEqual(["Color", "Size"]); // template spelling, no second colour option

        const plain = new CatalogEditor();
        const c = plain.addOption("colour");
        const palettes = [COMMON_COLOUR_TEMPLATE];
        expect(plain.templateOf(c, palettes)).toBe(COMMON_COLOUR_TEMPLATE);
        plain.toggleTemplateValue(c, COMMON_COLOUR_TEMPLATE.values.find((v) => v.value === "Red")!, palettes);
        plain.addValues(c, "Heather Grey");
        plain.toggleTemplateValue(c, COMMON_COLOUR_TEMPLATE.values[0], palettes); // Black
        expect(c.values.map((v) => [v.value, v.swatchHex])).toEqual([["Black", "#1f1f1f"], ["Red", "#c0392b"], ["Heather Grey", "#9e9e9e"]]);
        expect(plain.valuesNotInTemplate(c, palettes).map((v) => v.value)).toEqual(["Heather Grey"]);
        const twice = new CatalogEditor();
        twice.addValues(twice.addOption("Color"), "Red");
        twice.addValues(twice.addOption("Colour"), "Blue");
        expect(twice.optionProblems()).toContain('The option "Colour" is used twice.');
    });

    it("a display type chosen by the admin is kept", () => {
        const e = new CatalogEditor();
        const color = e.addOption("Color");
        e.setDisplayType(color, "dropdown");
        e.applyTemplate(templates);
        expect(color.displayType).toBe("dropdown");
    });

    it("the templates dialog saves options only, and checks names and values", () => {
        const e = CatalogEditor.fromTemplates(templates, true);
        e.options[1].displayType = "dropdown";
        expect(e.templatePayload().options[1]).toEqual({ name: "Size", displayType: "dropdown", values: [{ value: "S", swatchHex: null }, { value: "M", swatchHex: null }, { value: "L", swatchHex: null }] });
        expect(e.optionProblems()).toEqual([]);
        e.options[1].values[1].value = "s ";
        e.options[0].values[0].value = " ";
        expect(e.optionProblems()).toEqual(["Color: a value is empty.", 'Size: "s" is used twice.']);
        e.clearValues(e.options[0]);
        expect(e.optionProblems()).toContain("Color needs at least one value.");
    });
});
