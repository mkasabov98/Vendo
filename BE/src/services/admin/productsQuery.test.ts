import { Op } from "sequelize";
import { describe, expect, it } from "vitest";
import { buildAdminProductsQuery } from "./productsQuery";

// The where clause with its symbol keys made visible
const whereOf = (query: object) => buildAdminProductsQuery(query).where as Record<string | symbol, unknown>;

describe("buildAdminProductsQuery", () => {
    it("without filters: everything, newest first, id as tie-breaker", () => {
        expect(buildAdminProductsQuery({})).toEqual({ where: {}, order: [["createdAt", "DESC"], ["id", "DESC"]] });
    });

    it("search, categories (comma list or repeated), status", () => {
        const w = whereOf({ searchString: " mug ", categories: "2,abc,5", status: "active" });
        expect(w[Op.or]).toEqual([{ name: { [Op.like]: "%mug%" } }, { description: { [Op.like]: "%mug%" } }]);
        expect(w.productCategoryId).toEqual({ [Op.in]: [2, 5] });
        expect(w.isActive).toBe(true);
        expect(whereOf({ categories: ["3", "4"] }).productCategoryId).toEqual({ [Op.in]: [3, 4] });
        expect(whereOf({ status: "inactive" }).isActive).toBe(false);
    });

    it("stock filters on the product's total stock", () => {
        expect(whereOf({ stockFilter: "outofstock" }).stock).toBe(0);
        expect(whereOf({ stockFilter: "lowstock" }).stock).toEqual({ [Op.gt]: 0, [Op.lt]: 10 });
        expect(whereOf({ stockFilter: "instock" }).stock).toEqual({ [Op.gte]: 10 });
    });

    it("variant stock filters: active products (unless asking for inactive) with a matching variant", () => {
        const low = whereOf({ stockFilter: "lowvariants" });
        expect(low.isActive).toBe(true);
        expect(JSON.stringify(low[Op.and])).toContain("lv.stock > 0 AND lv.stock < 10");
        const soldOut = whereOf({ stockFilter: "soldoutvariants", status: "inactive" });
        expect(soldOut.isActive).toBe(false);
        expect(soldOut.hasOptions).toBe(true);
        expect(JSON.stringify(soldOut[Op.and])).toContain("sv.stock = 0");
    });

    it("sorts by whitelisted columns only", () => {
        expect(buildAdminProductsQuery({ sortBy: "reviews", sortDir: "asc" }).order).toEqual([["reviewsCount", "ASC"], ["id", "ASC"]]);
        expect(buildAdminProductsQuery({ sortBy: "password" }).order).toEqual([["createdAt", "DESC"], ["id", "DESC"]]);
    });
});
