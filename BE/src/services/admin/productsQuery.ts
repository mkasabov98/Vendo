import { Op, Order, WhereOptions, literal } from "sequelize";
import { lookup } from "../../lib/lookup";

// The filters and sort order of the admin products list (GET /app/admin/products), shared with the
// Excel export (GET /app/admin/products/export, EXCEL-TEMPLATES-PLAN.md Phase 4) so the file holds
// exactly the products the list shows. Moved unchanged from admin-products.controller.ts, plus the
// id as tie-breaker of the sort.

// Active, not archived variants with stock 0 of the listed product
export const SOLD_OUT_VARIANTS = "SELECT COUNT(*) FROM ProductVariants sv WHERE sv.productId = `Product`.`id` AND sv.archivedAt IS NULL AND sv.isActive = 1 AND sv.stock = 0";

const LOW_STOCK_VARIANTS = "SELECT 1 FROM ProductVariants lv WHERE lv.productId = `Product`.`id` AND lv.archivedAt IS NULL AND lv.isActive = 1 AND lv.stock > 0 AND lv.stock < 10";

export interface ProductsFilterQuery {
    searchString?: unknown;
    categories?: unknown;
    status?: unknown;
    stockFilter?: unknown;
    sortBy?: unknown;
    sortDir?: unknown;
}

const SORT_COLUMNS: Record<string, string> = {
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

// "1,2" or repeated (?categories=1&categories=2); what is not a number is dropped (as before)
function categoryIds(raw: unknown): number[] {
    if (typeof raw === "string") return raw.split(",").map(Number).filter(Boolean);
    if (Array.isArray(raw)) return (raw as string[]).map(Number).filter(Boolean);
    return [];
}

export function buildAdminProductsQuery(query: ProductsFilterQuery): { where: WhereOptions; order: Order } {
    const searchString = typeof query.searchString === "string" ? query.searchString.trim() : "";
    const sortDir = query.sortDir === "asc" ? "ASC" : "DESC";
    const status = typeof query.status === "string" && query.status ? query.status : "all";
    const stockFilter = typeof query.stockFilter === "string" && query.stockFilter ? query.stockFilter : "all";
    const categories = categoryIds(query.categories);
    const sortColumn = lookup(SORT_COLUMNS, query.sortBy) ?? "createdAt";

    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- built up key by key, incl. Op symbols
    const where: any = {};

    if (searchString) {
        where[Op.or] = [{ name: { [Op.like]: `%${searchString}%` } }, { description: { [Op.like]: `%${searchString}%` } }];
    }

    if (categories.length > 0) {
        where.productCategoryId = { [Op.in]: categories };
    }

    if (status === "active") {
        where.isActive = true;
    } else if (status === "inactive") {
        where.isActive = false;
    }

    if (stockFilter === "outofstock") {
        where.stock = 0;
    } else if (stockFilter === "lowstock") {
        where.stock = { [Op.gt]: 0, [Op.lt]: 10 };
    } else if (stockFilter === "instock") {
        where.stock = { [Op.gte]: 10 };
    } else if (stockFilter === "lowvariants") {
        // Products with an active variant with 0 < stock < 10 (the dashboard's low-stock list, all of it)
        if (status !== "inactive") where.isActive = true;
        where[Op.and] = [literal(`EXISTS (${LOW_STOCK_VARIANTS})`)];
    } else if (stockFilter === "soldoutvariants") {
        // Products with options where some active variant is sold out (PART2 Phase 4). Active ones unless the
        // status filter asks for inactive ones: a product sold out completely is inactive ("Out of stock").
        if (status !== "inactive") where.isActive = true;
        where.hasOptions = true;
        where[Op.and] = [literal(`EXISTS (${SOLD_OUT_VARIANTS.replace("COUNT(*)", "1")})`)];
    }

    // id breaks ties, so pages and the export keep one order
    return {
        where,
        order: [
            [sortColumn, sortDir],
            ["id", sortDir],
        ],
    };
}
