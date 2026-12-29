import { NextFunction, Request, Response } from "express";
import { Product } from "../../models/product.model";
import { ProductCategory } from "../../models/category.model";
import { FindAndCountOptions, Op, QueryTypes, literal } from "sequelize";
import sequelize from "../../config/database";
import { optionKey } from "../../services/catalog/pricing";
import { loadProductOptions, loadVariantDetails, toPublicVariant } from "../../services/catalog/productView";
import { loadOptionFilters, matchingVariantSql, OptionSelection, parseOptionSelection, productMatchesSql } from "../../services/catalog/filters";

export interface ProductQueryParams {
    limit: number;
    offset: number;
    categories: number[];
    sortBy: "asc" | "desc" | "reviews" | "id" | "price";
    searchString: string | null;
    options: OptionSelection; // option filters, e.g. { Size: ["M"], Color: ["Red"] } (PART2 Phase 2)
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
    const { pageNumber, itemsPerPage, categories, sortBy, searchString, options } = req.query;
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
        options: parseOptionSelection(options) ?? {}, // validated by productsQuery
    };
};

// GET "/app/products"
export const getAllProducts = async (req: Request, res: Response, next: NextFunction) => {
    const params: ProductQueryParams = getQueryParams(req);
    const { limit, offset, categories, sortBy, searchString, options } = params;

    const whereClause: any = { isActive: true };
    let orderClause: any = [["id", "ASC"]];
    let isAggregating: boolean = false;

    if (searchString) {
        whereClause[Op.or] = [{ name: { [Op.like]: `%${searchString}%` } }, { description: { [Op.like]: `%${searchString}%` } }];
    }

    if (categories.length > 0) {
        whereClause.productCategoryId = { [Op.in]: categories };
    }

    // Option filters: an in-stock variant with the selected values (EXISTS, so counts stay per product)
    const optionFilter = productMatchesSql(options);
    if (optionFilter) whereClause[Op.and] = [literal(optionFilter)];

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
                // With option filters: the variant the card opens (?variant=) when exactly one matches
                ...(optionFilter ? [[literal(matchingVariantSql(options)), "matchingVariantId"] as [ReturnType<typeof literal>, string]] : []),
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
            data: await withOptionSummaries(countResult.rows),
            meta,
        });
    } catch (error) {
        next(error);
    }
};

// Product cards (PART2, card redesign): what a product with options comes in, from what is in stock —
//   swatches: the colours (option shown as swatches, or named Color / Colour), in the product's order
//   sizes:    the number of sizes (option named Size)
// One query for the whole page. Products without options get neither.
export interface OptionSummary {
    swatches: { value: string; swatchHex: string | null }[];
    sizes: number;
}

async function withOptionSummaries(rows: Product[]) {
    const ids = rows.filter((p) => p.hasOptions).map((p) => p.id);
    const summaries = new Map<number, OptionSummary>();
    if (ids.length) {
        const values = await sequelize.query<{ productId: number; name: string; displayType: string; value: string; swatchHex: string | null }>(
            `SELECT o.productId, o.name, o.displayType, ov.value, ov.swatchHex
             FROM ProductOptions o
             JOIN ProductOptionValues ov ON ov.optionId = o.id AND ov.archivedAt IS NULL
             WHERE o.productId IN (:ids) AND o.archivedAt IS NULL
               AND EXISTS (SELECT 1 FROM ProductVariantValues pvv JOIN ProductVariants v ON v.id = pvv.variantId
                           WHERE pvv.optionValueId = ov.id AND v.isActive = 1 AND v.archivedAt IS NULL AND v.stock > 0)
             ORDER BY o.productId, o.position, ov.position`,
            { replacements: { ids }, type: QueryTypes.SELECT },
        );
        for (const v of values) {
            const s = summaries.get(v.productId) ?? { swatches: [], sizes: 0 };
            if (v.displayType === "swatch" || optionKey(v.name) === "color") s.swatches.push({ value: v.value, swatchHex: v.swatchHex });
            else if (optionKey(v.name) === "size") s.sizes++;
            summaries.set(v.productId, s);
        }
    }
    return rows.map((p) => ({ ...p.toJSON(), ...(p.hasOptions && { optionSummary: summaries.get(p.id) ?? { swatches: [], sizes: 0 } }) }));
}

// GET /app/products/filters?categories=1,2&searchString=…&options={"Size":["M"]}
// The option filters of the selected categories: [{ name, displayType, values: [{ value, swatchHex, count }] }]
// (services/catalog/filters.ts). `options` = the current selection, for the counts.
export const getOptionFilters = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const { categories, searchString, options } = getQueryParams(req);
        res.status(200).json(await loadOptionFilters(categories.filter((n) => Number.isInteger(n) && n > 0), searchString, options));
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
            attributes: ["id", "name", "description", "finalPrice", "maxPrice", "hasOptions", "imageUrl", "stock", "starReview", "reviewsCount", "sizeGuide"],
            include: [{ model: ProductCategory, as: "ProductCategory", where: { isActive: true }, required: true, attributes: ["id", "categoryName", "sizeGuide"] }],
        });
        if (!product) {
            throw { status: 404, message: "Item does not exist" };
        }
        // Options with their values, and the active variants (each with price, stock, image and the
        // ids of its values), so the page can resolve the customer's choice without another request.
        const { options, variants } = await loadProductOptions(product);
        // The size guide to show (PART2 Phase 3): the product's own, else its category's, else none
        const { sizeGuide: own, ProductCategory: category, ...fields } = product.toJSON() as Product & { ProductCategory?: ProductCategory };
        const { sizeGuide: categoryGuide, ...categoryFields } = category ?? ({} as Partial<ProductCategory>);
        res.status(200).json({ ...fields, ...(category && { ProductCategory: categoryFields }), sizeGuide: own ?? categoryGuide ?? null, options, variants });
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
