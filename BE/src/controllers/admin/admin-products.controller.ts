import { NextFunction, Response } from "express";
import { AuthRequest } from "../../middlewares/authenticate.middleware";
import { Product } from "../../models/product.model";
import { ProductCategory } from "../../models/category.model";
import { CartProduct } from "../../models/cartProduct.model";
import { col, fn, literal } from "sequelize";
import sequelize from "../../config/database";
import { ProductVariant } from "../../models/productVariant.model";
import { ProductDocument } from "../../validation/product.schemas";
import { BadRequestError, NotFoundError } from "../../errors/AppError";
import { createProduct as saveNewProduct, mapSaveError, updateProduct as saveProduct } from "../../services/catalog/saveProduct";
import { loadProductOptions } from "../../services/catalog/productView";
import { recomputeProductAggregates } from "../../services/catalog/aggregates";
import { buildAdminProductsQuery, SOLD_OUT_VARIANTS } from "../../services/admin/productsQuery";
import { matchingProductIds, writeCatalogWorkbook } from "../../services/admin/productsExport";
import { datedFilename, sendWorkbook, streamWorkbook } from "../../lib/excel/write";
import { buildStockWorkbook, countStockRows, loadStockRows, MAX_STOCK_ROWS } from "../../services/catalog/stockSheet";
import { importStockFile } from "../../services/catalog/stockImport";
import { importProductsFile } from "../../services/catalog/productImport";
import { buildProductsTemplate } from "../../services/catalog/productTemplate";
import { loadCategoryTemplates } from "../../services/catalog/templates";
import { idsOf } from "../../validation/query.schemas";
import { logger } from "../../lib/logger";

const withCategory = [{ model: ProductCategory, as: "ProductCategory", attributes: ["id", "categoryName", "isActive"] }];

// The product as the admin form edits it: product fields, category, and the options / values / variants
// (inactive variants included, with their own supply price / margin / image; archived ones left out).
async function adminProductDocument(productId: number) {
    const product = await Product.findByPk(productId, { include: withCategory });
    if (!product) throw new NotFoundError("Product not found");
    const { options, variants } = await loadProductOptions(product, { admin: true });
    return { ...product.toJSON(), options, variants };
}

// POST "/app/admin/products/create"
// Body (validated by createProductSchema): the product fields, and either `stock` (a product without
// options) or the full `options` + `variants` (see services/catalog/saveProduct.ts).
export const createProduct = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
        const id = await saveNewProduct(req.body as ProductDocument);
        res.status(201).json(await adminProductDocument(id));
    } catch (error) {
        next(mapSaveError(error));
    }
};

// PATCH "/app/admin/products/update/:productId"
export const updateProduct = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
        await saveProduct(Number(req.params.productId), req.body as ProductDocument);
        res.status(200).json(await adminProductDocument(Number(req.params.productId)));
    } catch (error) {
        next(mapSaveError(error));
    }
};

// GET "/app/admin/products/:productId"
export const getAdminProduct = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
        res.status(200).json(await adminProductDocument(Number(req.params.productId)));
    } catch (error) {
        next(error);
    }
};

// GET "/app/admin/products"
export const getAdminProducts = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
        const pageNumber = parseInt(req.query.pageNumber as string, 10) || 0;
        const itemsPerPage = parseInt(req.query.itemsPerPage as string, 10) || 20;
        const offset = pageNumber * itemsPerPage;
        const { where: whereClause, order } = buildAdminProductsQuery(req.query);

        const { count, rows } = await Product.findAndCountAll({
            where: whereClause,
            include: [{ model: ProductCategory, as: "ProductCategory", attributes: ["id", "categoryName", "isActive"] }],
            attributes: [
                "id",
                "name",
                "description",
                "supplyPrice",
                "margin",
                "finalPrice",
                "maxPrice",
                "hasOptions",
                [literal("(SELECT COUNT(*) FROM ProductVariants v WHERE v.productId = `Product`.`id` AND v.archivedAt IS NULL)"), "variantCount"],
                [literal(`(${SOLD_OUT_VARIANTS})`), "soldOutVariantCount"],
                "imageUrl",
                "stock",
                "starReview",
                "reviewsCount",
                "isActive",
                "createdAt",
                "updatedAt",
                "productCategoryId",
            ],
            order,
            limit: itemsPerPage,
            offset,
        });

        res.status(200).json({
            data: rows,
            meta: {
                totalItems: count as number,
                pageNumber,
                itemsPerPage,
                totalPages: Math.ceil((count as number) / itemsPerPage),
            },
        });
    } catch (error) {
        next(error);
    }
};

// GET "/app/admin/products/:productId/cart-count"
export const getProductCartCount = async (req: AuthRequest, res: Response, next: NextFunction) => {
    const productId = req.params.productId;
    try {
        const cartCount = await CartProduct.count({ where: { productId } });
        // Per variant, for the "setting a variant's stock to 0" warning of the product form
        const rows = (await CartProduct.findAll({
            where: { productId },
            attributes: ["variantId", [fn("COUNT", col("id")), "count"]],
            group: ["variantId"],
            raw: true,
        })) as unknown as { variantId: number; count: number | string }[];
        res.status(200).json({ cartCount, byVariant: Object.fromEntries(rows.map((r) => [r.variantId, Number(r.count)])) });
    } catch (error) {
        next(error);
    }
};

// DELETE "/app/admin/products/delete/:productId"
export const deleteProduct = async (req: AuthRequest, res: Response, next: NextFunction) => {
    const productId = req.params.productId;
    try {
        const product = await Product.findByPk(productId);
        if (!product) {
            throw { status: 404, message: "Product not found" };
        }
        product.isActive = false;
        await product.save();
        res.status(200).json({ message: "Product deactivated successfully" });
    } catch (error) {
        next(error);
    }
};

// PATCH "/app/admin/products/bulk-update"
// `stock` applies only to products without options (their only variant); products with options are
// skipped and reported, since one number cannot be the stock of every size/colour.
export const bulkUpdateProducts = async (req: AuthRequest, res: Response, next: NextFunction) => {
    const { ids, update } = req.body as { ids: number[]; update: { stock?: number; isActive?: boolean } };
    try {
        const skipped: { id: number; reason: "has_options" }[] = [];
        let targetIds = ids;

        await sequelize.transaction(async (t) => {
            if (update.stock !== undefined) {
                const products = await Product.findAll({ where: { id: ids }, attributes: ["id", "hasOptions"], order: [["id", "ASC"]], lock: t.LOCK.UPDATE, transaction: t });
                for (const p of products.filter((p) => p.hasOptions)) skipped.push({ id: p.id, reason: "has_options" });
                targetIds = products.filter((p) => !p.hasOptions).map((p) => p.id);
                if (targetIds.length > 0) {
                    await ProductVariant.update({ stock: update.stock }, { where: { productId: targetIds, isDefault: true, archivedAt: null }, transaction: t });
                    await recomputeProductAggregates(targetIds, t);
                }
            }
            if (update.isActive !== undefined && targetIds.length > 0) {
                await Product.update({ isActive: update.isActive }, { where: { id: targetIds }, transaction: t });
            }
        });
        res.status(200).json({ updated: targetIds.length, skipped });
    } catch (error) {
        next(error);
    }
};

// GET "/app/admin/products/export" — the products of the list as an Excel file, one row per variant
// (EXCEL-TEMPLATES-PLAN.md, Phase 4). Same filters and sort as GET "/app/admin/products", every matching product.
export const exportAdminProducts = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
        const { where, order } = buildAdminProductsQuery(req.query);
        const ids = await matchingProductIds(where, order);
        const categoryIds = String(req.query.categories ?? "")
            .split(",")
            .map(Number)
            .filter(Boolean);
        const categoryNames = categoryIds.length
            ? (await ProductCategory.findAll({ where: { id: categoryIds }, attributes: ["categoryName"], order: [["categoryName", "ASC"]] })).map((c) => c.categoryName)
            : [];
        let rows = 0;
        await streamWorkbook(res, datedFilename("products"), async (workbook) => {
            rows = (await writeCatalogWorkbook(workbook, ids, { query: req.query, categoryNames })).variants;
        });
        logger.info({ event: "excel.export", kind: "products", rows }, "Products exported");
    } catch (error) {
        next(error);
    }
};

// GET "/app/admin/products/stock/export" — the stock sheet: one row per variant, "New stock" to fill in
// (EXCEL-TEMPLATES-PLAN.md, Phase 5). The products of the list's filters, or only `ids` (the selection).
export const exportStockSheet = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
        const { where, order } = buildAdminProductsQuery(req.query);
        const selected = idsOf(req.query.ids);
        const productIds = await matchingProductIds(selected.length ? { id: selected } : where, order);
        const total = await countStockRows(productIds);
        if (total > MAX_STOCK_ROWS) {
            throw new BadRequestError(`Too many variants for one stock sheet (${total}). Narrow the filters to ${MAX_STOCK_ROWS.toLocaleString("en-US")} variants or fewer.`, {
                code: "EXPORT_TOO_LARGE",
                total,
            });
        }
        const workbook = await buildStockWorkbook(await loadStockRows(productIds));
        await sendWorkbook(res, datedFilename("stock"), workbook);
        logger.info({ event: "excel.export", kind: "stock", rows: total }, "Stock sheet exported");
    } catch (error) {
        next(error);
    }
};

// POST "/app/admin/products/stock/import?dryRun=true|false&force=true|false" — multipart, field "file".
// 200: a check (dryRun) or a successful import; 422: the import found problems and changed nothing.
export const importStockSheet = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
        const query = res.locals.query as { dryRun?: string; force?: string };
        const dryRun = query.dryRun === "true";
        const result = await importStockFile(req.file!.buffer, { dryRun, force: query.force === "true", userId: req.user?.id ?? null });
        logger.info(
            { event: "excel.import", kind: "stock", dryRun: String(dryRun), rows: result.summary.rows, problems: result.problems.filter((p) => p.severity !== "warning").length },
            dryRun ? "Stock sheet checked" : result.ok ? "Stock sheet imported" : "Stock sheet refused",
        );
        res.status(!dryRun && !result.ok ? 422 : 200).json(result);
    } catch (error) {
        next(error);
    }
};

// GET "/app/admin/products/import/template?categoryId=" — the products template (EXCEL-TEMPLATES-PLAN.md Phase 7).
// With a category, its option templates are suggested in the Option / Value columns.
export const productsTemplate = async (_req: AuthRequest, res: Response, next: NextFunction) => {
    try {
        const { categoryId } = res.locals.query as { categoryId?: number };
        const categories = await ProductCategory.findAll({ attributes: ["id", "categoryName", "isActive"] });
        const category = categoryId !== undefined ? categories.find((c) => c.id === categoryId) : undefined;
        if (categoryId !== undefined && !category) throw new NotFoundError("Category not found");
        const workbook = buildProductsTemplate({
            categories: categories.map((c) => ({ name: c.categoryName, isActive: !!c.isActive })),
            category: category ? { name: category.categoryName } : null,
            templates: category ? await loadCategoryTemplates(category.id) : [],
        });
        const slug = category ? `_${category.categoryName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}` : "";
        await sendWorkbook(res, `products-template${slug}.xlsx`, workbook);
    } catch (error) {
        next(error);
    }
};

// POST "/app/admin/products/import?dryRun=&skipExisting=&createInactive=" — multipart, field "file".
// 200: a check or a successful import; 422: problems, nothing created.
export const importProducts = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
        const query = res.locals.query as { dryRun?: string; skipExisting?: string; createInactive?: string };
        const dryRun = query.dryRun === "true";
        const result = await importProductsFile(req.file!.buffer, { dryRun, skipExisting: query.skipExisting === "true", createInactive: query.createInactive !== "false" });
        logger.info(
            { event: "excel.import", kind: "products", dryRun: String(dryRun), rows: result.summary.rows, problems: result.problems.filter((p) => p.severity !== "warning").length, count: result.summary.created.length },
            dryRun ? "Products file checked" : result.ok ? "Products created from a file" : "Products file refused",
        );
        res.status(!dryRun && !result.ok ? 422 : 200).json(result);
    } catch (error) {
        next(error);
    }
};
