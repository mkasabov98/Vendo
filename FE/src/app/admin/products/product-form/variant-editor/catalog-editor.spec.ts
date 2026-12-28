import { AdminProductDocument } from "../../../models/admin-products.models";
import { CatalogEditor, finalPrice, skuCode, suggestDisplayType } from "./catalog-editor";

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
