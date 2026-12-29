import { Op, Transaction, UniqueConstraintError } from "sequelize";
import sequelize from "../../config/database";
import { AppError, BadRequestError } from "../../errors/AppError";
import { ColumnDef } from "../../lib/excel/columns";
import { CellValue, fileKindOf, readSheet, readWorkbook, RowProblem, SheetRow } from "../../lib/excel/read";
import { hasErrors, problemsFromZod, sortAndCap } from "../../lib/excel/zodToRows";
import { ProductCategory } from "../../models/category.model";
import { Product } from "../../models/product.model";
import { ProductVariant } from "../../models/productVariant.model";
import { catalogProblems, createProductSchema, OptionInput, ProductDocument, VariantInput } from "../../validation/product.schemas";
import { suggestDisplayType, swatchFor } from "./optionDefaults";
import { effectivePrice, nameKey, optionKey } from "./pricing";
import { MAX_OPTIONS_IN_SHEET, PRODUCT_SHEET_COLUMNS } from "./productSheet";
import { createProduct, MAX_PRICE, mapSaveError } from "./saveProduct";
import { applyTemplateSpelling, loadCategoryTemplates, TemplateView } from "./templates";

// Creating products from the Excel template (EXCEL-TEMPLATES-PLAN.md, Phase 7).
//
// One row per variant; rows with the same "Product key" are one product. Product details are read from a
// product's first row (later rows may repeat them, but not differ). Each product becomes the same document
// the admin form sends and is checked with the same schema (createProductSchema + catalogProblems), then
// created with the same code (saveProduct.createProduct). All products are created in ONE transaction:
// all or none.

export const PRODUCTS_FILE_KIND = "vendo.products.v1";
export const PRODUCTS_SHEET = "Products";
export const MAX_IMPORT_PRODUCTS = 200;
export const MAX_IMPORT_ROWS = 5_000;

const REQUIRED_HEADERS = new Set(["productKey", "name", "description", "category", "supplyPrice", "margin", "imageUrl", "stock"]);
// The columns as the import reads them (same headers as the template and the catalog export)
export const IMPORT_COLUMNS: ColumnDef<never>[] = PRODUCT_SHEET_COLUMNS.map((c) => ({
    key: c.key,
    header: c.header,
    kind: c.kind,
    required: c.key === "productKey", // every row belongs to a product
    requiredHeader: REQUIRED_HEADERS.has(c.key),
}));
const HEADER = Object.fromEntries(PRODUCT_SHEET_COLUMNS.map((c) => [c.key, c.header])) as Record<string, string>;

// Product fields: read from the first row of a product; later rows may leave them blank or repeat them
const PRODUCT_FIELDS = ["name", "description", "category", "supplyPrice", "margin", "imageUrl", "productActive"] as const;
const REQUIRED_PRODUCT_FIELDS = ["name", "description", "category", "supplyPrice", "margin", "imageUrl"] as const;

// ── Types ────────────────────────────────────────────────────────────────────────────────────────

export interface CategoryRef {
    id: number;
    name: string;
    isActive: boolean;
}

export interface ImportOptions {
    createInactive: boolean; // every product inactive (to review before publishing)
    skipExisting: boolean; // products with the same name in the same category are not created again
}

export interface PlannedProduct {
    key: string;
    rows: number[]; // sheet rows, in order
    doc: ProductDocument;
    name: string;
    category: CategoryRef | null;
    variants: number;
    stock: number;
    minPrice: number | null;
    maxPrice: number | null;
    active: boolean;
    skipped?: { existingId: number };
}

// One line of the preview: "Rows 2-5 · Basic Tee · Clothing · 4 variants · 18 in stock · 11.00"
export interface ProductLine {
    rows: string;
    key: string;
    name: string;
    category: string;
    variants: number;
    stock: number;
    price: string;
    active: boolean;
}

export interface ProductsImportSummary {
    rows: number;
    products: number; // to create (check) / created (import)
    variants: number;
    totalStock: number;
    inactive: number; // of the products, created inactive
    skippedExisting: number;
    created: { id: number; name: string }[]; // after an import
    lines: ProductLine[];
}

export interface ProductsImportResult {
    dryRun: boolean;
    ok: boolean;
    summary: ProductsImportSummary;
    problems: RowProblem[];
    problemsTruncated: boolean;
}

// ── Grouping and building (pure) ─────────────────────────────────────────────────────────────────

export function groupRows(rows: SheetRow[]): { key: string; rows: SheetRow[] }[] {
    const groups = new Map<string, { key: string; rows: SheetRow[] }>();
    for (const row of rows) {
        const key = String(row.values.productKey ?? "").trim();
        if (!key) continue; // reported by readSheet ("is required")
        const k = key.toLowerCase();
        if (!groups.has(k)) groups.set(k, { key, rows: [] });
        groups.get(k)!.rows.push(row);
    }
    return [...groups.values()];
}

const text = (value: CellValue | undefined) => (value === undefined ? undefined : String(value).trim() || undefined);
const num = (value: CellValue | undefined) => (typeof value === "number" ? value : undefined);

function sameValue(field: (typeof PRODUCT_FIELDS)[number], a: CellValue, b: CellValue): boolean {
    if (field === "category") return nameKey(String(a)) === nameKey(String(b));
    if (typeof a === "string" || typeof b === "string") return String(a).trim() === String(b).trim();
    return a === b;
}

const money = (n: number) => n.toFixed(2);

export function buildProduct(
    group: { key: string; rows: SheetRow[] },
    sheet: string,
    context: { categories: Map<string, CategoryRef>; templates: Map<number, TemplateView[]>; options: ImportOptions; cellProblems?: Set<string> },
): { plan: PlannedProduct; problems: RowProblem[] } {
    const problems: RowProblem[] = [];
    const problem = (row: number, column: string | null, message: string, severity?: "warning") => problems.push({ sheet, row, column, message, ...(severity ? { severity } : {}) });
    const rows = group.rows;
    const first = rows[0];
    const reported = new Set<string>(); // product fields with an own problem (their zod issues are dropped)

    // 1. Product fields from the first row; the other rows may repeat them but not differ
    const product: Partial<Record<(typeof PRODUCT_FIELDS)[number], CellValue>> = {};
    for (const field of PRODUCT_FIELDS) product[field] = first.values[field];
    for (const row of rows.slice(1)) {
        for (const field of PRODUCT_FIELDS) {
            const value = row.values[field];
            if (value !== undefined && product[field] !== undefined && !sameValue(field, value, product[field]!)) {
                problem(row.rowNumber, HEADER[field], `differs from row ${first.rowNumber}, the first row of product "${group.key}" (leave it blank on the other rows)`);
            }
        }
    }
    // A cell the reader could not read (e.g. "high" in Margin %) already has its problem: not also "is required"
    const unreadable = (row: number, field: string) => context.cellProblems?.has(`${row}|${HEADER[field]}`) ?? false;
    for (const field of REQUIRED_PRODUCT_FIELDS) {
        if (product[field] === undefined && unreadable(first.rowNumber, field)) {
            reported.add(field);
        } else if (product[field] === undefined) {
            problem(first.rowNumber, HEADER[field], `is required on the first row of product "${group.key}"`);
            reported.add(field);
        }
    }

    // 2. Category (by name)
    let category: CategoryRef | null = null;
    if (product.category !== undefined) {
        category = context.categories.get(nameKey(String(product.category))) ?? null;
        if (!category) {
            problem(first.rowNumber, HEADER.category, `Unknown category "${String(product.category).trim()}". Use a category from the list.`);
            reported.add("category");
        }
    }

    // 3. Options: Option N / Value N pairs, in the order the names first appear; each row is a variant
    interface OptionAcc {
        name: string;
        key: string;
        firstRow: number;
        column: number;
        values: { value: string; firstRow: number; column: number }[];
    }
    const options: OptionAcc[] = [];
    const variantValues: Record<string, string>[] = [];
    const incompleteOptionRows = new Set<number>(); // their "one value of each option" problem is a follow-up
    for (const row of rows) {
        const values: Record<string, string> = {};
        const seen = new Map<string, number>();
        for (let n = 1; n <= MAX_OPTIONS_IN_SHEET; n++) {
            const name = text(row.values[`option${n}`]);
            const value = text(row.values[`value${n}`]);
            if (!name && !value) continue;
            if (!name) {
                problem(row.rowNumber, `Option ${n}`, `is required when Value ${n} is filled in (e.g. Size)`);
                incompleteOptionRows.add(row.rowNumber);
                continue;
            }
            if (!value) {
                problem(row.rowNumber, `Value ${n}`, `is required when Option ${n} is filled in`);
                incompleteOptionRows.add(row.rowNumber);
                continue;
            }
            const key = optionKey(name);
            if (seen.has(key)) {
                problem(row.rowNumber, `Option ${n}`, `"${name}" is already in Option ${seen.get(key)} of this row`);
                continue;
            }
            seen.set(key, n);
            let option = options.find((o) => o.key === key);
            if (!option) {
                option = { name, key, firstRow: row.rowNumber, column: n, values: [] };
                options.push(option);
            }
            if (!option.values.some((v) => nameKey(v.value) === nameKey(value))) option.values.push({ value, firstRow: row.rowNumber, column: n });
            values[option.name] = value;
        }
        variantValues.push(values);
    }

    // Display type and swatches: from the category's template, else as the admin form suggests
    const templates = category ? (context.templates.get(category.id) ?? []) : [];
    const templateOf = new Map(templates.map((t) => [optionKey(t.name), t]));
    const spelled = applyTemplateSpelling(
        options.map((o) => ({ name: o.name, values: o.values.map((v) => ({ value: v.value, swatchHex: null as string | null })) })),
        templates,
    );
    const docOptions = spelled.map((o, i) => {
        const displayType = templateOf.get(options[i].key)?.displayType ?? suggestDisplayType(o.name, o.values.map((v) => v.value));
        return {
            name: options[i].name, // as typed: the variants refer to it; the save applies the template's spelling
            displayType,
            values: o.values.map((v, j) => ({
                value: options[i].values[j].value,
                swatchHex: displayType === "swatch" ? (v.swatchHex ?? swatchFor(v.value)) : null,
            })),
        };
    });

    // 4. Variants
    const docVariants = rows.map((row, i) => {
        const stock = num(row.values.stock);
        if (stock === undefined && row.values.stock === undefined) problem(row.rowNumber, HEADER.stock, "is required (0 or more)");
        return {
            values: variantValues[i],
            sku: text(row.values.sku) ?? null,
            stock: stock ?? 0,
            supplyPrice: num(row.values.variantSupplyPrice) ?? null,
            margin: num(row.values.variantMargin) ?? null,
            imageUrl: text(row.values.variantImageUrl) ?? null,
            isActive: row.values.variantActive === undefined ? true : row.values.variantActive === true,
        };
    });

    // 5. Active: inactive when asked, without stock, or in an inactive category (never refused: explained)
    const supplyPrice = num(product.supplyPrice);
    const margin = num(product.margin);
    const stock = docVariants.filter((v) => v.isActive).reduce((n, v) => n + v.stock, 0);
    let active = context.options.createInactive ? false : product.productActive !== false;
    if (active && stock === 0) {
        active = false;
        problem(first.rowNumber, HEADER.stock, `Product "${group.key}" has no stock: it will be created inactive`, "warning");
    } else if (active && category && !category.isActive) {
        active = false;
        problem(first.rowNumber, HEADER.category, `Category "${category.name}" is inactive: the product will be created inactive`, "warning");
    }

    // A margin typed as "120%" in Excel can arrive as 1.2
    const lowMargin = (m: number | undefined, row: number, column: string) => {
        if (m !== undefined && m > 0 && m < 5) problem(row, column, `is ${m}%. If you meant ${Math.round(m * 10000) / 100}%, enter ${Math.round(m * 10000) / 100}`, "warning");
    };
    lowMargin(margin, first.rowNumber, HEADER.margin);
    rows.forEach((row, i) => lowMargin(docVariants[i].margin ?? undefined, row.rowNumber, HEADER.variantMargin));

    // Final prices (for the preview, and the form's maximum)
    const prices: number[] = [];
    if (supplyPrice !== undefined && margin !== undefined) {
        rows.forEach((row, i) => {
            const price = effectivePrice({ supplyPrice, margin }, { supplyPrice: docVariants[i].supplyPrice, margin: docVariants[i].margin }).finalPrice;
            if (price > MAX_PRICE) problem(row.rowNumber, docVariants[i].supplyPrice !== null ? HEADER.variantSupplyPrice : HEADER.supplyPrice, "gives a price above the maximum of 99,999,999.99");
            else if (docVariants[i].isActive) prices.push(price);
        });
    }

    const doc = {
        name: text(product.name),
        description: text(product.description),
        productCategoryId: category?.id,
        supplyPrice,
        margin,
        imageUrl: text(product.imageUrl),
        isActive: active,
        options: docOptions,
        variants: docVariants,
    } as ProductDocument;

    // 6. The admin form's checks (shapes, ranges, URL, SKU format, limits, repeated values and combinations)
    // The option rules (catalogProblems) are run on their own too: zod skips them while a field has a problem,
    // which would show them only after a second check.
    const parsed = createProductSchema.safeParse(doc);
    const catalogIssues = catalogProblems(doc as { options?: OptionInput[]; variants?: VariantInput[] }).map(([path, message]) => ({ path, message }));
    if (!parsed.success || catalogIssues.length) {
        const fieldOf: Record<string, string> = { name: "name", description: "description", productCategoryId: "category", supplyPrice: "supplyPrice", margin: "margin", imageUrl: "imageUrl" };
        const zodIssues = parsed.success ? [] : parsed.error.issues.filter((issue) => issue.code !== "custom"); // custom = catalogProblems
        const issues = [...zodIssues, ...catalogIssues].filter((issue) => !(typeof issue.path[0] === "string" && reported.has(fieldOf[issue.path[0]] ?? "")));
        const locate = (path: PropertyKey[]) => {
            const [head, index, rest, valueIndex] = path;
            if (head === "variants" && typeof index === "number") {
                const columns: Record<string, string> = { sku: HEADER.sku, stock: HEADER.stock, supplyPrice: HEADER.variantSupplyPrice, margin: HEADER.variantMargin, imageUrl: HEADER.variantImageUrl, isActive: HEADER.variantActive, values: "Option 1" };
                return { row: rows[index]?.rowNumber ?? first.rowNumber, column: columns[String(rest)] ?? null };
            }
            if (head === "options" && typeof index === "number" && options[index]) {
                const option = options[index];
                if (rest === "values" && typeof valueIndex === "number" && option.values[valueIndex]) {
                    const v = option.values[valueIndex];
                    return { row: v.firstRow, column: `Value ${v.column}` };
                }
                return { row: option.firstRow, column: `Option ${option.column}` };
            }
            const columns: Record<string, string> = { name: HEADER.name, description: HEADER.description, productCategoryId: HEADER.category, supplyPrice: HEADER.supplyPrice, margin: HEADER.margin, imageUrl: HEADER.imageUrl, isActive: HEADER.productActive };
            return { row: first.rowNumber, column: columns[String(head)] ?? null };
        };
        problems.push(
            ...problemsFromZod({ issues } as never, sheet, locate)
                .filter((p) => !(incompleteOptionRows.has(p.row) && p.message.startsWith("must have exactly one value of each option")))
                .map((p) => ({ ...p, message: friendly(p.message) })),
        );
    }

    return {
        plan: {
            key: group.key,
            rows: rows.map((r) => r.rowNumber),
            doc: parsed.success ? (parsed.data as ProductDocument) : doc,
            name: text(product.name) ?? group.key,
            category,
            variants: rows.length,
            stock,
            minPrice: prices.length ? Math.min(...prices) : null,
            maxPrice: prices.length ? Math.max(...prices) : null,
            active,
        },
        problems,
    };
}

// Zod's messages in the admin's words ("Too small: expected number to be >=0" -> "must be 0 or more")
export function friendly(message: string): string {
    const small = /^Too small: expected number to be >=?(-?[\d.]+)$/.exec(message);
    if (small) return `must be ${small[1]} or more`;
    const big = /^Too big: expected number to be <=?(-?[\d.]+)$/.exec(message);
    if (big) return `must be at most ${Number(big[1]).toLocaleString("en-US")}`;
    const long = /^Too big: expected string to have <=?(\d+) characters$/.exec(message);
    if (long) return `is too long (at most ${long[1]} characters)`;
    if (message === "Invalid URL") return "must be a link starting with http:// or https://";
    if (/^Invalid input: expected number/.test(message)) return "must be a number";
    if (/^Invalid input: expected int/.test(message) || message === "Invalid input: expected int, received number") return "must be a whole number";
    return message;
}

export function toLine(plan: PlannedProduct): ProductLine {
    const first = plan.rows[0];
    const last = plan.rows[plan.rows.length - 1];
    return {
        rows: first === last ? String(first) : `${first}–${last}`,
        key: plan.key,
        name: plan.name,
        category: plan.category?.name ?? "",
        variants: plan.variants,
        stock: plan.stock,
        price: plan.minPrice === null ? "" : plan.minPrice === plan.maxPrice ? money(plan.minPrice) : `${money(plan.minPrice)}–${money(plan.maxPrice!)}`,
        active: plan.active,
    };
}

// ── Checks across the file and against the database ──────────────────────────────────────────────

// The same SKU in two products of the file (within one product: catalogProblems)
export function duplicateSkuProblems(plans: PlannedProduct[], sheet: string): RowProblem[] {
    const problems: RowProblem[] = [];
    const firstUse = new Map<string, { row: number; key: string }>();
    for (const plan of plans) {
        (plan.doc.variants ?? []).forEach((v, i) => {
            const sku = v.sku?.trim().toLowerCase();
            if (!sku) return;
            const first = firstUse.get(sku);
            if (first && first.key !== plan.key) {
                problems.push({ sheet, row: plan.rows[i], column: HEADER.sku, message: `"${v.sku}" is also used on row ${first.row} (product "${first.key}")` });
            } else if (!first) firstUse.set(sku, { row: plan.rows[i], key: plan.key });
        });
    }
    return problems;
}

// ── The whole import ─────────────────────────────────────────────────────────────────────────────

class RollBack extends Error {
    constructor(readonly problem: RowProblem) {
        super("rollback");
    }
}

function sheetNameOf(workbook: Awaited<ReturnType<typeof readWorkbook>>): string {
    if (workbook.getWorksheet(PRODUCTS_SHEET)) return PRODUCTS_SHEET;
    return (workbook.worksheets.find((s) => s.state === "visible") ?? workbook.worksheets[0])?.name ?? PRODUCTS_SHEET;
}

export async function importProductsFile(buffer: Buffer, options: ImportOptions & { dryRun: boolean }): Promise<ProductsImportResult> {
    const workbook = await readWorkbook(buffer);
    const kind = fileKindOf(workbook);
    if (kind && kind !== PRODUCTS_FILE_KIND) {
        throw new BadRequestError("This is not a products template. Download it from Products > New Product > Import from Excel.", { code: "WRONG_FILE_KIND" });
    }
    const sheet = sheetNameOf(workbook);
    const read = readSheet(workbook, sheet, IMPORT_COLUMNS, { maxRows: MAX_IMPORT_ROWS });
    const summary: ProductsImportSummary = { rows: read.rows.length, products: 0, variants: 0, totalStock: 0, inactive: 0, skippedExisting: 0, created: [], lines: [] };
    const problems: RowProblem[] = [...read.problems];
    const result = (): ProductsImportResult => ({ dryRun: options.dryRun, ok: !hasErrors(problems), summary, ...sortAndCap(problems) });
    if (hasErrors(read.problems) && read.rows.length === 0) return result();

    const groups = groupRows(read.rows);
    if (groups.length > MAX_IMPORT_PRODUCTS) {
        problems.push({ sheet, row: 1, column: null, message: `Too many products: ${groups.length}. At most ${MAX_IMPORT_PRODUCTS} per file: split it into several files.` });
        return result();
    }

    // Categories by name, and the option templates of the categories used
    const categories = new Map(
        (await ProductCategory.findAll({ attributes: ["id", "categoryName", "isActive"] })).map((c) => [nameKey(c.categoryName), { id: c.id, name: c.categoryName, isActive: !!c.isActive }]),
    );
    const usedCategories = new Set(groups.map((g) => categories.get(nameKey(String(g.rows[0].values.category ?? "")))?.id).filter((id): id is number => id !== undefined));
    const templates = new Map<number, TemplateView[]>();
    for (const id of usedCategories) templates.set(id, await loadCategoryTemplates(id));

    const plans: PlannedProduct[] = [];
    const cellProblems = new Set(read.problems.map((p) => `${p.row}|${p.column}`));
    for (const group of groups) {
        const built = buildProduct(group, sheet, { categories, templates, options, cellProblems });
        plans.push(built.plan);
        problems.push(...built.problems);
    }

    // Products that already exist (same name, same category): a warning; skipped on request
    const names = [...new Set(plans.map((p) => p.doc.name).filter((n): n is string => !!n))];
    const existing = names.length ? await Product.findAll({ where: { name: { [Op.in]: names } }, attributes: ["id", "name", "productCategoryId"] }) : [];
    for (const plan of plans) {
        const match = existing.find((p) => nameKey(p.name) === nameKey(plan.doc.name ?? "") && p.productCategoryId === plan.category?.id);
        if (!match) continue;
        if (options.skipExisting) {
            plan.skipped = { existingId: match.id };
            summary.skippedExisting++;
            problems.push({ sheet, row: plan.rows[0], column: HEADER.name, message: `"${match.name}" already exists in ${plan.category!.name} (ID ${match.id}): skipped`, severity: "warning" });
        } else {
            problems.push({
                sheet,
                row: plan.rows[0],
                column: HEADER.name,
                message: `"${match.name}" already exists in ${plan.category!.name} (ID ${match.id}): it will be created again. Tick "Skip products that already exist" to leave it out.`,
                severity: "warning",
            });
        }
    }
    const toCreate = plans.filter((p) => !p.skipped);
    // Problems of skipped products do not matter
    const skippedRows = new Set(plans.filter((p) => p.skipped).flatMap((p) => p.rows));
    for (let i = problems.length - 1; i >= 0; i--) if (skippedRows.has(problems[i].row) && problems[i].severity !== "warning") problems.splice(i, 1);

    // SKUs: twice in the file, or already used in the shop
    problems.push(...duplicateSkuProblems(toCreate, sheet));
    const skus = toCreate.flatMap((p) => (p.doc.variants ?? []).map((v) => v.sku?.trim()).filter((s): s is string => !!s));
    if (skus.length) {
        const taken = await ProductVariant.findAll({ where: { sku: { [Op.in]: skus } }, attributes: ["sku"], include: [{ model: Product, as: "Product", attributes: ["id", "name"] }] });
        const takenBy = new Map(taken.map((v) => [String(v.sku).toLowerCase(), v.Product]));
        for (const plan of toCreate) {
            (plan.doc.variants ?? []).forEach((v, i) => {
                const by = v.sku ? takenBy.get(v.sku.trim().toLowerCase()) : undefined;
                if (by) problems.push({ sheet, row: plan.rows[i], column: HEADER.sku, message: `"${v.sku}" is already used by "${by.name}" (ID ${by.id})` });
            });
        }
    }

    summary.products = toCreate.length;
    summary.variants = toCreate.reduce((n, p) => n + p.variants, 0);
    summary.totalStock = toCreate.reduce((n, p) => n + p.stock, 0);
    summary.inactive = toCreate.filter((p) => !p.active).length;
    summary.lines = toCreate.map(toLine);
    if (options.dryRun || hasErrors(problems) || toCreate.length === 0) return result();

    // Create: all products in one transaction, in file order. A problem found while saving (e.g. a SKU taken
    // by another admin a moment ago) rolls everything back and is reported on the product's first row.
    try {
        summary.created = await sequelize.transaction(async (t: Transaction) => {
            const created: { id: number; name: string }[] = [];
            for (const plan of toCreate) {
                try {
                    created.push({ id: await createProduct(plan.doc, t), name: plan.name });
                } catch (error) {
                    const mapped = mapSaveError(error);
                    const message = mapped instanceof AppError ? mapped.message : error instanceof UniqueConstraintError ? "A value is already used by another product" : null;
                    if (!message) throw error;
                    throw new RollBack({ sheet, row: plan.rows[0], column: null, message: `Product "${plan.key}" could not be created: ${message}. Nothing was created.` });
                }
            }
            return created;
        });
    } catch (error) {
        if (!(error instanceof RollBack)) throw error;
        problems.push(error.problem);
    }
    return result();
}
