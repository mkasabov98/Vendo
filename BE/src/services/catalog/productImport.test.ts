import ExcelJS from "exceljs";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
    Object.assign(process.env, { DB_HOST: "127.0.0.1", DB_PORT: "1", DB_NAME: "test", DB_USER: "test", DB_PASSWORD: "test" });
});
vi.mock("./templates", async (original) => ({ ...(await original<typeof import("./templates")>()), loadCategoryTemplates: vi.fn(async () => []) }));
vi.mock("./saveProduct", async (original) => ({ ...(await original<typeof import("./saveProduct")>()), createProduct: vi.fn() }));

import sequelize from "../../config/database";
import { ConflictError } from "../../errors/AppError";
import { SheetRow } from "../../lib/excel/read";
import { addMetaSheet } from "../../lib/excel/write";
import { ProductCategory } from "../../models/category.model";
import { Product } from "../../models/product.model";
import { ProductVariant } from "../../models/productVariant.model";
import { buildProduct, CategoryRef, duplicateSkuProblems, friendly, groupRows, importProductsFile, MAX_IMPORT_PRODUCTS, toLine } from "./productImport";
import { buildProductsTemplate } from "./productTemplate";
import { PRODUCT_SHEET_COLUMNS } from "./productSheet";
import { createProduct } from "./saveProduct";
import { loadCategoryTemplates, TemplateView } from "./templates";

// ── Rows as readSheet returns them ───────────────────────────────────────────────────────────────

type Values = SheetRow["values"];
const base: Values = { name: "Basic Tee", description: "A tee", category: "Clothing", supplyPrice: 10, margin: 50, imageUrl: "https://img.example.com/tee.jpg" };
const row = (rowNumber: number, values: Values): SheetRow => ({ rowNumber, values });
const tee = (): SheetRow[] => [
    row(2, { productKey: "TEE-01", ...base, option1: "Colour", value1: "red", option2: "Size", value2: "M", sku: "TEE-R-M", stock: 5 }),
    row(3, { productKey: "TEE-01", option1: "Colour", value1: "red", option2: "Size", value2: "L", sku: "TEE-R-L", stock: 0 }),
    row(4, { productKey: "tee-01", option1: "Colour", value1: "Navy", option2: "Size", value2: "M", sku: "TEE-N-M", stock: 3, variantSupplyPrice: 12 }),
];

const clothing: CategoryRef = { id: 2, name: "Clothing", isActive: true };
const archive: CategoryRef = { id: 9, name: "Archive", isActive: false };
const colourTemplate: TemplateView = { name: "Color", displayType: "swatch", position: 0, values: [{ value: "Red", swatchHex: "#ff0000", position: 0 }] };
const context = (options = { createInactive: false, skipExisting: false }, templates: TemplateView[] = []) => ({
    categories: new Map([
        ["clothing", clothing],
        ["archive", archive],
    ]),
    templates: new Map([[2, templates]]),
    options,
});
const build = (rows: SheetRow[], ctx = context()) => buildProduct(groupRows(rows)[0], "Products", ctx);

describe("groupRows", () => {
    it("groups by product key (case-insensitive), in file order", () => {
        const groups = groupRows([...tee(), row(5, { productKey: "MUG", stock: 1 })]);
        expect(groups.map((g) => [g.key, g.rows.map((r) => r.rowNumber)])).toEqual([
            ["TEE-01", [2, 3, 4]],
            ["MUG", [5]],
        ]);
    });
});

describe("buildProduct", () => {
    it("turns the rows into the admin form's document: options in first-seen order, one variant per row", () => {
        const { plan, problems } = build(tee());
        expect(problems).toEqual([]);
        expect(plan.doc).toEqual({
            name: "Basic Tee",
            description: "A tee",
            productCategoryId: 2,
            supplyPrice: 10,
            margin: 50,
            imageUrl: "https://img.example.com/tee.jpg",
            isActive: true,
            options: [
                { name: "Colour", displayType: "swatch", values: [{ value: "red", swatchHex: "#c0392b" }, { value: "Navy", swatchHex: "#1f2a44" }] },
                { name: "Size", displayType: "buttons", values: [{ value: "M", swatchHex: null }, { value: "L", swatchHex: null }] },
            ],
            variants: [
                { values: { Colour: "red", Size: "M" }, sku: "TEE-R-M", stock: 5, supplyPrice: null, margin: null, imageUrl: null, isActive: true },
                { values: { Colour: "red", Size: "L" }, sku: "TEE-R-L", stock: 0, supplyPrice: null, margin: null, imageUrl: null, isActive: true },
                { values: { Colour: "Navy", Size: "M" }, sku: "TEE-N-M", stock: 3, supplyPrice: 12, margin: null, imageUrl: null, isActive: true },
            ],
        });
        expect(toLine(plan)).toEqual({ rows: "2–4", key: "TEE-01", name: "Basic Tee", category: "Clothing", variants: 3, stock: 8, price: "15.00–18.00", active: true });
    });

    it("takes the display type and swatch from the category's template", () => {
        const { plan } = build(tee(), context(undefined, [colourTemplate]));
        expect(plan.doc.options![0]).toMatchObject({ displayType: "swatch", values: [{ value: "red", swatchHex: "#ff0000" }, { value: "Navy", swatchHex: "#1f2a44" }] });
    });

    it("a product without options is one row, with its SKU kept", () => {
        const { plan, problems } = build([row(7, { productKey: "MUG", ...base, category: "Clothing", sku: "MUG-1", stock: 40 })]);
        expect(problems).toEqual([]);
        expect(plan.doc.options).toEqual([]);
        expect(plan.doc.variants).toEqual([{ values: {}, sku: "MUG-1", stock: 40, supplyPrice: null, margin: null, imageUrl: null, isActive: true }]);
    });

    it("product details only on the first row: a different value on another row is an error; missing ones too", () => {
        const rows = tee();
        rows[1].values.name = "Other Tee";
        rows[1].values.category = "clothing"; // the same category in other letters is fine
        delete rows[0].values.imageUrl;
        const { problems } = build(rows);
        expect(problems.map((p) => [p.row, p.column, p.message])).toEqual([
            [3, "Name", 'differs from row 2, the first row of product "TEE-01" (leave it blank on the other rows)'],
            [2, "Image URL", 'is required on the first row of product "TEE-01"'],
        ]);
    });

    it("unknown category; option without value and value without option; the same option twice in a row", () => {
        const { problems } = build([
            row(2, { productKey: "P", ...base, category: "Shoess", option1: "Size", value1: "", option2: "Size", value2: "L", stock: 1 }),
            row(3, { productKey: "P", value1: "M", stock: 1 }),
        ]);
        expect(problems.map((p) => [p.row, p.column, p.message])).toEqual([
            [2, "Category", 'Unknown category "Shoess". Use a category from the list.'],
            [2, "Value 1", "is required when Option 1 is filled in"],
            [3, "Option 1", "is required when Value 1 is filled in (e.g. Size)"],
            // row 2 has Size only once (Option 1 was incomplete), so no "already in" problem; row 3's missing Size
            // is a follow-up of its incomplete pair, so it is not reported twice
        ]);
    });

    it("the form's checks, on the right row and column: a combination twice, a bad SKU, stock missing", () => {
        const rows = tee();
        rows[2].values.value1 = "Red"; // row 4 = row 2's combination (red, M)? no: red / M vs Red / M -> the same
        rows[2].values.sku = "bad sku!";
        delete rows[1].values.stock;
        const { problems } = build(rows);
        expect(problems.map((p) => [p.row, p.column, p.message])).toEqual(
            expect.arrayContaining([
                [3, "Stock", "is required (0 or more)"],
                [4, "SKU", "may only contain letters, digits, '.', '_' and '-' (max 64)"],
                [4, "Option 1", "this combination is used twice"],
            ]),
        );
    });

    it("the same option name in two spellings is one option (Colour = Color)", () => {
        const rows = tee();
        rows[1].values.option1 = "Color";
        expect(build(rows).plan.doc.options!.map((o) => o.name)).toEqual(["Colour", "Size"]);
    });

    it("active: inactive when asked, without stock, or in an inactive category (warnings, never refused)", () => {
        expect(build(tee(), context({ createInactive: true, skipExisting: false })).plan.active).toBe(false);

        const noStock = build([row(2, { productKey: "P", ...base, stock: 0 })]);
        expect(noStock.plan.active).toBe(false);
        expect(noStock.problems).toEqual([{ sheet: "Products", row: 2, column: "Stock", message: 'Product "P" has no stock: it will be created inactive', severity: "warning" }]);

        const inactiveCategory = build([row(2, { productKey: "P", ...base, category: "Archive", stock: 3 })]);
        expect(inactiveCategory.plan.active).toBe(false);
        expect(inactiveCategory.problems[0]).toMatchObject({ column: "Category", severity: "warning" });
        expect(build([row(2, { productKey: "P", ...base, productActive: false, stock: 3 })]).plan.active).toBe(false);
    });

    it("a margin that looks like a fraction (\"120%\" typed in Excel arrives as 1.2) is a warning", () => {
        const { problems } = build([row(2, { productKey: "P", ...base, margin: 1.2, stock: 3 })]);
        expect(problems).toEqual([{ sheet: "Products", row: 2, column: "Margin %", message: "is 1.2%. If you meant 120%, enter 120", severity: "warning" }]);
    });

    it("a price above the maximum is an error on the price column", () => {
        const { problems } = build([row(2, { productKey: "P", ...base, supplyPrice: 99_999_999, margin: 50, stock: 1 })]);
        expect(problems).toContainEqual(expect.objectContaining({ row: 2, column: "Supply price", message: "gives a price above the maximum of 99,999,999.99" }));
    });
});

describe("friendly", () => {
    it("puts zod's messages in the admin's words", () => {
        expect(friendly("Too small: expected number to be >=0")).toBe("must be 0 or more");
        expect(friendly("Too small: expected number to be >=0.01")).toBe("must be 0.01 or more");
        expect(friendly("Too big: expected number to be <=999.99")).toBe("must be at most 999.99");
        expect(friendly("Too big: expected string to have <=255 characters")).toBe("is too long (at most 255 characters)");
        expect(friendly("Invalid URL")).toBe("must be a link starting with http:// or https://");
        expect(friendly("this combination is used twice")).toBe("this combination is used twice");
    });
    it("is used for the form's checks", () => {
        const { problems } = build([row(2, { productKey: "P", ...base, imageUrl: "not a link", stock: -1 })]);
        expect(problems.map((p) => [p.column, p.message])).toEqual([
            ["Image URL", "must be a link starting with http:// or https://"],
            ["Stock", "must be 0 or more"],
        ]);
    });
});

describe("no follow-up problems", () => {
    it("an unreadable cell is not also 'required'; an incomplete option pair is not also 'one value of each option'", async () => {
        const result = await importProductsFile(
            await file([
                { ...teeRows()[0], margin: "high" },
                { ...teeRows()[1], option1: null, value1: "red" },
            ]),
            { dryRun: true, createInactive: true, skipExisting: false },
        );
        expect(result.problems.map((p) => [p.row, p.column, p.message])).toEqual([
            [2, "Margin %", "must be a number"],
            [3, "Option 1", "is required when Value 1 is filled in (e.g. Size)"],
        ]);
    });
});

describe("duplicateSkuProblems", () => {
    it("the same SKU in two products of the file", () => {
        const a = build(tee()).plan;
        const b = build([row(9, { productKey: "OTHER", ...base, sku: "tee-r-m", stock: 1 })]).plan;
        expect(duplicateSkuProblems([a, b], "Products")).toEqual([{ sheet: "Products", row: 9, column: "SKU", message: '"tee-r-m" is also used on row 2 (product "TEE-01")' }]);
    });
});

// ── The whole import (database stubbed) ──────────────────────────────────────────────────────────

const HEADERS = PRODUCT_SHEET_COLUMNS.map((c) => c.header);
async function file(rows: Values[], options: { kind?: string; sheet?: string } = {}): Promise<Buffer> {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet(options.sheet ?? "Products");
    ws.addRow(HEADERS);
    for (const values of rows) ws.addRow(PRODUCT_SHEET_COLUMNS.map((c) => (values[c.key] === true ? "Yes" : values[c.key] === false ? "No" : (values[c.key] ?? null))));
    if (options.kind) addMetaSheet(wb, options.kind);
    return Buffer.from((await wb.xlsx.writeBuffer()) as ArrayBuffer);
}
const teeRows = (): Values[] => tee().map((r) => r.values);
const mugRow: Values = { productKey: "MUG", ...base, name: "Mug", sku: "MUG-1", stock: 40 };

let committed: boolean;
beforeEach(() => {
    vi.restoreAllMocks();
    committed = false;
    vi.spyOn(ProductCategory, "findAll").mockResolvedValue([
        { id: 2, categoryName: "Clothing", isActive: true },
        { id: 9, categoryName: "Archive", isActive: false },
    ] as never);
    vi.spyOn(Product, "findAll").mockResolvedValue([] as never);
    vi.spyOn(ProductVariant, "findAll").mockResolvedValue([] as never);
    vi.spyOn(sequelize, "transaction").mockImplementation((async (run: (t: unknown) => Promise<unknown>) => {
        const result = await run({ id: "t" });
        committed = true;
        return result;
    }) as never);
    vi.mocked(loadCategoryTemplates).mockReset().mockResolvedValue([]);
    let nextId = 500;
    vi.mocked(createProduct).mockReset().mockImplementation(async () => nextId++);
});

describe("importProductsFile", () => {
    it("check: a preview per product, nothing created", async () => {
        const result = await importProductsFile(await file([...teeRows(), mugRow]), { dryRun: true, createInactive: true, skipExisting: false });
        expect(result.ok).toBe(true);
        expect(result.summary).toMatchObject({ rows: 4, products: 2, variants: 4, totalStock: 48, inactive: 2, skippedExisting: 0, created: [] });
        expect(result.summary.lines.map((l) => [l.rows, l.name, l.variants, l.stock, l.price, l.active])).toEqual([
            ["2–4", "Basic Tee", 3, 8, "15.00–18.00", false],
            ["5", "Mug", 1, 40, "15.00", false],
        ]);
        expect(createProduct).not.toHaveBeenCalled();
        expect(loadCategoryTemplates).toHaveBeenCalledWith(2);
    });

    it("import: every product in one transaction, in file order", async () => {
        const result = await importProductsFile(await file([...teeRows(), mugRow]), { dryRun: false, createInactive: false, skipExisting: false });
        expect(result.ok).toBe(true);
        expect(result.summary.created).toEqual([
            { id: 500, name: "Basic Tee" },
            { id: 501, name: "Mug" },
        ]);
        expect(vi.mocked(createProduct).mock.calls.map((c) => [c[0].name, c[0].isActive, c[1]])).toEqual([
            ["Basic Tee", true, { id: "t" }],
            ["Mug", true, { id: "t" }],
        ]);
        expect(committed).toBe(true);
    });

    it("a problem while saving rolls everything back and is reported on the product's first row", async () => {
        vi.mocked(createProduct).mockImplementationOnce(async () => 500).mockRejectedValueOnce(new ConflictError('SKU MUG-1 is already used by "Old mug"'));
        const result = await importProductsFile(await file([...teeRows(), mugRow]), { dryRun: false, createInactive: true, skipExisting: false });
        expect(result.ok).toBe(false);
        expect(result.summary.created).toEqual([]);
        expect(result.problems).toContainEqual(expect.objectContaining({ row: 5, message: 'Product "MUG" could not be created: SKU MUG-1 is already used by "Old mug". Nothing was created.' }));
        expect(committed).toBe(false);
    });

    it("one bad row: nothing created", async () => {
        const result = await importProductsFile(await file([...teeRows(), { ...mugRow, supplyPrice: "cheap" }]), { dryRun: false, createInactive: true, skipExisting: false });
        expect(result.ok).toBe(false);
        expect(result.problems).toContainEqual(expect.objectContaining({ row: 5, column: "Supply price", message: "must be a number" }));
        expect(createProduct).not.toHaveBeenCalled();
    });

    it("SKUs already used in the shop", async () => {
        vi.mocked(ProductVariant.findAll).mockResolvedValue([{ sku: "MUG-1", Product: { id: 3, name: "Old mug" } }] as never);
        const result = await importProductsFile(await file([mugRow]), { dryRun: true, createInactive: true, skipExisting: false });
        expect(result.problems).toEqual([{ sheet: "Products", row: 2, column: "SKU", message: '"MUG-1" is already used by "Old mug" (ID 3)' }]);
    });

    it("products that already exist: a warning, or skipped (with their problems) on request", async () => {
        vi.mocked(Product.findAll).mockResolvedValue([{ id: 77, name: "basic tee", productCategoryId: 2 }] as never);
        const warned = await importProductsFile(await file([...teeRows(), mugRow]), { dryRun: true, createInactive: true, skipExisting: false });
        expect(warned.ok).toBe(true);
        expect(warned.problems[0]).toMatchObject({ row: 2, severity: "warning", message: expect.stringMatching(/already exists in Clothing \(ID 77\): it will be created again/) });
        expect(warned.summary.products).toBe(2);

        vi.mocked(ProductVariant.findAll).mockResolvedValue([{ sku: "TEE-R-M", Product: { id: 77, name: "Basic Tee" } }] as never);
        const skipped = await importProductsFile(await file([...teeRows(), mugRow]), { dryRun: false, createInactive: true, skipExisting: true });
        expect(skipped.ok).toBe(true); // the existing tee's SKU does not matter: it is skipped
        expect(skipped.summary).toMatchObject({ products: 1, skippedExisting: 1, created: [{ id: 500, name: "Mug" }] });
    });

    it("refuses another Vendo file and more than the maximum of products", async () => {
        await expect(importProductsFile(await file([mugRow], { kind: "vendo.stock.v2" }), { dryRun: true, createInactive: true, skipExisting: false })).rejects.toMatchObject({ status: 400 });
        const many = Array.from({ length: MAX_IMPORT_PRODUCTS + 1 }, (_, i) => ({ ...mugRow, productKey: `P${i}` }));
        const result = await importProductsFile(await file(many), { dryRun: true, createInactive: true, skipExisting: false });
        expect(result.problems).toEqual([{ sheet: "Products", row: 1, column: null, message: `Too many products: ${MAX_IMPORT_PRODUCTS + 1}. At most ${MAX_IMPORT_PRODUCTS} per file: split it into several files.` }]);
    });
});

describe("the template", () => {
    const categories = [
        { name: "Clothing", isActive: true },
        { name: "Archive", isActive: false },
    ];
    const sizes: TemplateView = { name: "Size", displayType: "buttons", position: 1, values: ["XS", "S", "M"].map((value, position) => ({ value, swatchHex: null, position })) };

    it("sheets, dropdowns (strict for category and Yes/No, suggestions for options), required headers, file kind", async () => {
        const built = buildProductsTemplate({ categories, category: { name: "Clothing" }, templates: [colourTemplate, sizes] });
        const wb = new ExcelJS.Workbook();
        await wb.xlsx.load((await built.xlsx.writeBuffer()) as ExcelJS.Buffer);
        expect(wb.worksheets.map((w) => [w.name, w.state])).toEqual([
            ["Products", "visible"],
            ["Example", "visible"],
            ["Instructions", "visible"],
            ["Lists", "veryHidden"],
            ["Meta", "veryHidden"],
        ]);
        const ws = wb.getWorksheet("Products")!;
        const col = (header: string) => HEADERS.indexOf(header) + 1;
        expect(ws.getCell(2, col("Category")).dataValidation).toMatchObject({ type: "list", showErrorMessage: true });
        expect(ws.getCell(2, col("Value 2")).dataValidation).toMatchObject({ type: "list" });
        expect(ws.getCell(2, col("Value 2")).dataValidation.showErrorMessage).not.toBe(true); // a suggestion: other values may be typed
        expect(ws.getCell(2, col("Stock")).dataValidation).toMatchObject({ type: "whole", formulae: [0] });
        expect(ws.getCell(1, col("Margin %")).note).toBeTruthy();
        expect(wb.getWorksheet("Lists")!.getCell("A2").value).toBe("Clothing"); // active categories first
        expect(wb.getWorksheet("Meta")!.getCell("B1").value).toBe("vendo.products.v1");
        expect(wb.getWorksheet("Example")!.getCell(2, col("Option 1")).value).toBe("Color");
        expect(wb.getWorksheet("Example")!.getCell(2, col("Option 2")).value).toBe("Size");
    });

    it("round trip: the Example rows pasted into the Products sheet import without problems", async () => {
        const built = buildProductsTemplate({ categories, category: null, templates: [] });
        const example = built.getWorksheet("Example")!;
        const products = built.getWorksheet("Products")!;
        example.eachRow((r, n) => {
            if (n > 1) products.getRow(n).values = (r.values as unknown[]).slice(1) as ExcelJS.CellValue[];
        });
        const result = await importProductsFile(Buffer.from((await built.xlsx.writeBuffer()) as ArrayBuffer), { dryRun: true, createInactive: true, skipExisting: false });
        expect(result.problems).toEqual([]);
        expect(result.summary).toMatchObject({ products: 2, variants: 5, totalStock: 80 });
        expect(result.summary.lines.map((l) => l.name)).toEqual(["Organic Cotton Tee", "Ceramic Mug"]);
    });
});
