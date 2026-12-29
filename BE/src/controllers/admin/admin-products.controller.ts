import { NextFunction, Response } from "express";
import { AuthRequest } from "../../middlewares/authenticate.middleware";
import { Product } from "../../models/product.model";
import { ProductCategory } from "../../models/category.model";
import { CartProduct } from "../../models/cartProduct.model";
import { Op, col, fn, literal } from "sequelize";
import sequelize from "../../config/database";
import { ProductVariant } from "../../models/productVariant.model";
import { ProductDocument } from "../../validation/product.schemas";
import { NotFoundError } from "../../errors/AppError";
import { createProduct as saveNewProduct, mapSaveError, updateProduct as saveProduct } from "../../services/catalog/saveProduct";
import { loadProductOptions } from "../../services/catalog/productView";
import { recomputeProductAggregates } from "../../services/catalog/aggregates";
import { lookup } from "../../lib/lookup";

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

// Active, not archived variants with stock 0 of the listed product
const SOLD_OUT_VARIANTS = "SELECT COUNT(*) FROM ProductVariants sv WHERE sv.productId = `Product`.`id` AND sv.archivedAt IS NULL AND sv.isActive = 1 AND sv.stock = 0";

const LOW_STOCK_VARIANTS = "SELECT 1 FROM ProductVariants lv WHERE lv.productId = `Product`.`id` AND lv.archivedAt IS NULL AND lv.isActive = 1 AND lv.stock > 0 AND lv.stock < 10";

// GET "/app/admin/products"
export const getAdminProducts = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
        const pageNumber = parseInt(req.query.pageNumber as string, 10) || 0;
        const itemsPerPage = parseInt(req.query.itemsPerPage as string, 10) || 20;
        const offset = pageNumber * itemsPerPage;
        const searchString = req.query.searchString ? (req.query.searchString as string).trim() : null;
        const sortDir = (req.query.sortDir as string) === "asc" ? "ASC" : "DESC";
        const status = (req.query.status as string) || "all";
        const stockFilter = (req.query.stockFilter as string) || "all";

        const rawCategories = req.query.categories;
        let categories: number[] = [];
        if (rawCategories) {
            if (typeof rawCategories === "string") {
                categories = rawCategories.split(",").map(Number).filter(Boolean);
            } else if (Array.isArray(rawCategories)) {
                categories = (rawCategories as string[]).map(Number).filter(Boolean);
            }
        }

        const sortByMap: Record<string, string> = {
            id: "id",
            name: "name",
            finalPrice: "finalPrice",
            supplyPrice: "supplyPrice",
            margin: "margin",
            stock: "stock",
            reviews: "reviewsCount",
            rating: "starReview",
            createdAt: "createdAt",
            updatedAt: "updatedAt",
        };
        const sortColumn = lookup(sortByMap, req.query.sortBy) ?? "createdAt";

        const whereClause: any = {};

        if (searchString) {
            whereClause[Op.or] = [{ name: { [Op.like]: `%${searchString}%` } }, { description: { [Op.like]: `%${searchString}%` } }];
        }

        if (categories.length > 0) {
            whereClause.productCategoryId = { [Op.in]: categories };
        }

        if (status === "active") {
            whereClause.isActive = true;
        } else if (status === "inactive") {
            whereClause.isActive = false;
        }

        if (stockFilter === "outofstock") {
            whereClause.stock = 0;
        } else if (stockFilter === "lowstock") {
            whereClause.stock = { [Op.gt]: 0, [Op.lt]: 10 };
        } else if (stockFilter === "instock") {
            whereClause.stock = { [Op.gte]: 10 };
        } else if (stockFilter === "lowvariants") {
            // Products with an active variant with 0 < stock < 10 (the dashboard's low-stock list, all of it)
            if (status !== "inactive") whereClause.isActive = true;
            whereClause[Op.and] = [literal(`EXISTS (${LOW_STOCK_VARIANTS})`)];
        } else if (stockFilter === "soldoutvariants") {
            // Products with options where some active variant is sold out (PART2 Phase 4). Active ones unless the
            // status filter asks for inactive ones: a product sold out completely is inactive ("Out of stock").
            if (status !== "inactive") whereClause.isActive = true;
            whereClause.hasOptions = true;
            whereClause[Op.and] = [literal(`EXISTS (${SOLD_OUT_VARIANTS.replace("COUNT(*)", "1")})`)];
        }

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
            order: [[sortColumn, sortDir]],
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
