import { NextFunction, Request, Response } from "express";
import { Product } from "../../models/product.model";
import { ProductCategory } from "../../models/category.model";
import { FindAndCountOptions, Op, literal } from "sequelize";
import { loadProductOptions, loadVariantDetails, toPublicVariant } from "../../services/catalog/productView";

export interface ProductQueryParams {
    limit: number;
    offset: number;
    categories: number[];
    sortBy: "asc" | "desc" | "reviews" | "id" | "price";
    searchString: string | null;
    pageNumber: number;
    itemsPerPage: number;
}

export interface PaginationMeta {
    totalItems: number;
    pageNumber: number;
    itemsPerPage: number;
    totalPages: number;
}

const getQueryParams = (req: Request): ProductQueryParams => {
    const { pageNumber, itemsPerPage, categories, sortBy, searchString } = req.query;
    const limit = parseInt(itemsPerPage as string, 10) || 10;
    const pNum = parseInt(pageNumber as string, 10) || 0;
    let updatedCategories: number[];
    if (!categories) {
        updatedCategories = [];
    } else if (typeof categories === "string") {
        updatedCategories = categories.split(",").map(Number);
    } else if (Array.isArray(categories)) {
        updatedCategories = categories.map(Number);
    }

    return {
        limit,
        pageNumber: pNum,
        itemsPerPage: limit,
        offset: pNum * limit,
        categories: updatedCategories,
        sortBy: (sortBy as ProductQueryParams["sortBy"]) || "id",
        searchString: searchString ? (searchString as string).trim() : null,
    };
};

// GET "/app/products"
export const getAllProducts = async (req: Request, res: Response, next: NextFunction) => {
    const params: ProductQueryParams = getQueryParams(req);
    const { limit, offset, categories, sortBy, searchString } = params;

    const whereClause: any = { isActive: true };
    let orderClause: any = [["id", "ASC"]];
    let isAggregating: boolean = false;

    if (searchString) {
        whereClause[Op.or] = [{ name: { [Op.like]: `%${searchString}%` } }, { description: { [Op.like]: `%${searchString}%` } }];
    }

    if (categories.length > 0) {
        whereClause.productCategoryId = { [Op.in]: categories };
    }

    if (sortBy === "reviews") {
        orderClause = [["reviewsCount", "DESC"]];
    } else if (sortBy === "asc" || sortBy === "desc") {
        orderClause = [["finalPrice", sortBy.toUpperCase()]];
    }

    try {
        const queryOptions: FindAndCountOptions = {
            where: whereClause,
            order: orderClause,
            limit,
            offset,
            // finalPrice = lowest variant price, maxPrice > finalPrice -> the card shows "From $X";
            // hasOptions -> the card links to the page ("Choose options") instead of adding to the cart
            attributes: [
                "id", "name", "description", "finalPrice", "maxPrice", "hasOptions", "imageUrl", "stock", "starReview", "reviewsCount", "productCategoryId",
                // Products without options: the variant the card's "Add to cart" adds (null with options)
                [literal("(SELECT v.id FROM ProductVariants v WHERE v.productId = `Product`.`id` AND v.isDefault = 1 AND v.archivedAt IS NULL AND `Product`.`hasOptions` = 0 LIMIT 1)"), "defaultVariantId"],
            ],
            include: [{ model: ProductCategory, as: "ProductCategory", where: { isActive: true }, required: true, attributes: [] }],
        };

        const countResult = await Product.findAndCountAll(queryOptions);
        const totalCount = isAggregating ? countResult.rows.length : (countResult.count as number);
        const meta: PaginationMeta = {
            totalItems: totalCount,
            pageNumber: params.pageNumber,
            itemsPerPage: limit,
            totalPages: Math.ceil(totalCount / limit),
        };

        res.status(200).json({
            data: countResult.rows as Product[],
            meta,
        });
    } catch (error) {
        next(error);
    }
};

// GET /app/products/variants?ids=1,2
// The guest cart (kept in the browser) only stores variant ids and quantities: this returns what the
// cart shows for each variant, in the same shape as the lines of GET /app/cart (lineId null, no quantity).
// Unknown ids are left out; the browser drops those lines.
export const getVariantsForCart = async (req: Request, res: Response, next: NextFunction) => {
    const raw = req.query.ids;
    const ids = (!raw ? [] : Array.isArray(raw) ? raw : String(raw).split(","))
        .map(Number)
        .filter((n) => Number.isInteger(n) && n > 0);

    try {
        const details = await loadVariantDetails(ids);
        const items = [...new Set(ids)]
            .filter((id) => details.has(id))
            .map((id) => ({ lineId: null, ...toPublicVariant(details.get(id)!) }));
        res.status(200).json({ items });
    } catch (error) {
        next(error);
    }
};

// GET "/app/products/:productId"
export const getProductById = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const product = await Product.findOne({
            where: { id: req.params.productId, isActive: true },
            attributes: ["id", "name", "description", "finalPrice", "maxPrice", "hasOptions", "imageUrl", "stock", "starReview", "reviewsCount"],
            include: [{ model: ProductCategory, as: "ProductCategory", where: { isActive: true }, required: true, attributes: ["id", "categoryName"] }],
        });
        if (!product) {
            throw { status: 404, message: "Item does not exist" };
        }
        // Options with their values, and the active variants (each with price, stock, image and the
        // ids of its values), so the page can resolve the customer's choice without another request.
        const { options, variants } = await loadProductOptions(product);
        res.status(200).json({ ...product.toJSON(), options, variants });
    } catch (error) {
        next(error);
    }
};

// GET /app/products/categories
export const getAllCategories = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const categories = await ProductCategory.findAll({
            where: {
                isActive: true,
                id: {
                    [Op.in]: literal(
                        "(SELECT DISTINCT productCategoryId FROM Products WHERE isActive = 1 AND productCategoryId IS NOT NULL)"
                    ),
                },
            },
            attributes: ["id", "categoryName"],
        });
        res.status(200).json(categories);
    } catch (error) {
        next(error);
    }
};
