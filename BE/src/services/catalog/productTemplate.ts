import ExcelJS from "exceljs";
import { ColumnDef } from "../../lib/excel/columns";
import { addListsSheet, addMetaSheet, addSheet, addTemplateHelp } from "../../lib/excel/write";
import { MAX_IMPORT_PRODUCTS, MAX_IMPORT_ROWS, PRODUCTS_FILE_KIND, PRODUCTS_SHEET } from "./productImport";
import { MAX_OPTIONS_IN_SHEET, PRODUCT_SHEET_COLUMNS } from "./productSheet";
import { TemplateView } from "./templates";

// The products template (EXCEL-TEMPLATES-PLAN.md, Phase 7): the "Products" sheet to fill in (one row per
// variant), an "Example" sheet, "Instructions", and hidden "Lists" (dropdowns) and "Meta" sheets.
// With a category, its option templates become suggestions in the Option / Value columns.

const NOTES: Record<string, string> = {
    productKey: "Required on every row. Any label (e.g. TEE-01). Rows with the same key are one product: one row per variant.",
    name: "Required on the product's first row. On its other rows leave it blank (or repeat it exactly).",
    description: "Required on the product's first row.",
    category: "Required on the product's first row. Choose from the list.",
    supplyPrice: "Required on the product's first row: what the product costs you, e.g. 12.50. The default for its variants.",
    margin: "Required on the product's first row, in percent: 120 means 120% (price = supply price x 2.2).",
    imageUrl: "Required on the product's first row: a link to the picture (https://...). Pictures pasted into Excel are not read.",
    productActive: "Yes or No (blank = Yes). The import can also create all products inactive, to review them first.",
    sku: "Optional, unique in the shop. Letters, digits, . _ - (max 64).",
    stock: "Required on every row: the stock of this variant (0 or more).",
    variantSupplyPrice: "Optional: a different supply price for this variant. Blank = the product's.",
    variantMargin: "Optional: a different margin for this variant, in percent. Blank = the product's.",
    variantImageUrl: "Optional: a picture for this variant. Blank = the product's.",
    variantActive: "Yes or No (blank = Yes).",
};

const INSTRUCTIONS = (categoryName: string | null, templates: TemplateView[]) => [
    "How to create products with this file",
    "",
    "1. In the Products sheet, fill in ONE ROW PER VARIANT. Rows with the same Product key (any label, e.g. TEE-01) are one product.",
    "   A product without options (one size, one colour) is a single row with the Option / Value columns left blank.",
    "2. The product's details (Name, Description, Category, Supply price, Margin %, Image URL, Active) are needed on its FIRST row only.",
    "3. Options: write the option in 'Option 1' and its value in 'Value 1' (e.g. Size / M), up to 3 options per variant.",
    "   Every variant of a product needs a value for each of the product's options, and no combination twice.",
    "4. Margin % is in percent: 120 means 120%. The price is supply price x (1 + margin / 100).",
    "5. Images are links (https://...). Pictures pasted into the sheet are not read.",
    "6. Upload the file in Vendo: Products > New Product > Import from Excel. 'Check file' shows the products it will create and",
    "   any problems by row and column, and creates nothing. 'Import' creates all products together, or none if there is a problem.",
    "",
    `Limits: ${MAX_IMPORT_PRODUCTS} products and ${MAX_IMPORT_ROWS} rows per file; 3 options, 30 values per option and 100 variants per product.`,
    "Products that already exist (same name in the same category) are shown by the check; they can be skipped.",
    "",
    ...(categoryName
        ? templates.length
            ? [`Made for "${categoryName}": the Option / Value columns suggest its options (${templates.map((t) => t.name).join(", ")}). Other values can be typed too.`]
            : [`Made for "${categoryName}", which has no option templates: type the options you need.`]
        : []),
    "See the Example sheet for a filled-in product with options and one without.",
];

// Example rows: a product with two options (from the category's templates when there are), and one without.
function exampleRows(categoryName: string, templates: TemplateView[]): (string | number | null)[][] {
    const [a, b] = [templates[0], templates[1]];
    const optionA = a ? { name: a.name, values: a.values.slice(0, 2).map((v) => v.value) } : { name: "Color", values: ["Black", "White"] };
    const optionB = b ? { name: b.name, values: b.values.slice(0, 2).map((v) => v.value) } : { name: "Size", values: ["M", "L"] };
    while (optionA.values.length < 2) optionA.values.push(`Value ${optionA.values.length + 1}`);
    while (optionB.values.length < 2) optionB.values.push(`Value ${optionB.values.length + 1}`);
    const code = (s: string) => s.replace(/[^A-Za-z0-9]/g, "").slice(0, 3).toUpperCase() || "X";

    const rows: (string | number | null)[][] = [];
    let first = true;
    for (const va of optionA.values) {
        for (const vb of optionB.values) {
            rows.push([
                "TEE-01",
                first ? "Organic Cotton Tee" : null,
                first ? "Soft organic cotton t-shirt with a classic fit." : null,
                first ? categoryName : null,
                first ? 8.5 : null,
                first ? 120 : null,
                first ? "https://example.com/images/tee.jpg" : null,
                first ? "Yes" : null,
                optionA.name, va, optionB.name, vb, null, null,
                `TEE-${code(va)}-${code(vb)}`,
                10, null, null, null, null,
            ]);
            first = false;
        }
    }
    rows.push(["MUG-01", "Ceramic Mug", "350 ml stoneware mug, dishwasher safe.", categoryName, 3.2, 150, "https://example.com/images/mug.jpg", "Yes", null, null, null, null, null, null, "MUG-350", 40, null, null, null, null]);
    return rows;
}

export function buildProductsTemplate(input: { categories: { name: string; isActive: boolean }[]; category: { name: string } | null; templates: TemplateView[] }): ExcelJS.Workbook {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = "Vendo";

    // Active categories first in the dropdown
    const categoryNames = [...input.categories].sort((x, y) => Number(y.isActive) - Number(x.isActive) || x.name.localeCompare(y.name)).map((c) => c.name);
    const lists: Record<string, string[]> = { Categories: categoryNames, Options: input.templates.map((t) => t.name) };
    for (let n = 1; n <= MAX_OPTIONS_IN_SHEET; n++) lists[`Values ${n}`] = input.templates[n - 1]?.values.map((v) => v.value) ?? [];

    const columns: ColumnDef<never>[] = PRODUCT_SHEET_COLUMNS.map((c) => ({ ...(c as ColumnDef<never>), get: undefined, note: NOTES[c.key] }));
    // The Lists sheet is added after the visible sheets, so it does not come first in the workbook
    const sheet = addSheet(workbook, PRODUCTS_SHEET, columns);
    const example = addSheet(workbook, "Example", columns);
    exampleRows(input.category?.name ?? categoryNames[0] ?? "Clothing", input.templates).forEach((values) => example.sheet.addRow(values));
    example.sheet.getColumn(1).eachCell((cell, row) => {
        if (row > 1) cell.font = { italic: true };
    });

    const help = workbook.addWorksheet("Instructions");
    help.getColumn(1).width = 130;
    INSTRUCTIONS(input.category?.name ?? null, input.templates).forEach((line, i) => (help.getCell(i + 1, 1).value = line));
    help.getCell(1, 1).font = { bold: true, size: 13 };

    const ranges = addListsSheet(workbook, lists);
    for (const column of columns) {
        if (column.key === "category") column.list = ranges.Categories;
        if (column.key === "productActive" || column.key === "variantActive") column.list = ["Yes", "No"];
        if (column.key === "stock") column.min = 0;
        const option = /^option(\d)$/.exec(column.key);
        const value = /^value(\d)$/.exec(column.key);
        // Suggestions only: other options / values may be typed (as in the admin form)
        if (option && input.templates.length) Object.assign(column, { list: ranges.Options, strictList: false });
        if (value && lists[`Values ${value[1]}`].length) Object.assign(column, { list: ranges[`Values ${value[1]}`], strictList: false });
    }
    addTemplateHelp(sheet.sheet, columns, { rows: MAX_IMPORT_ROWS });
    // Required columns stand out
    const required = new Set(["productKey", "name", "description", "category", "supplyPrice", "margin", "imageUrl", "stock"]);
    columns.forEach((c, i) => {
        if (required.has(c.key)) sheet.sheet.getCell(1, i + 1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFF4CC" } };
    });

    addMetaSheet(workbook, PRODUCTS_FILE_KIND, input.category ? { category: input.category.name } : {});
    return workbook;
}
