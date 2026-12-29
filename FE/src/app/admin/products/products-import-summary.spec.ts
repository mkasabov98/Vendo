import { ProductsImportSummary } from "../models/admin-products.models";
import { ImportResult } from "../models/import.models";
import { productsSummaryLines, productsTable } from "./products-import-summary";

const result = (s: Partial<ProductsImportSummary>, dryRun = true, ok = true): ImportResult<ProductsImportSummary> => ({
    dryRun,
    ok,
    problems: [],
    summary: { rows: 5, products: 2, variants: 5, totalStock: 80, inactive: 2, skippedExisting: 0, created: [], lines: [], ...s },
});

describe("productsSummaryLines", () => {
    it("a check, all inactive", () => {
        expect(productsSummaryLines(result({}))).toEqual(["2 products with 5 variants and 80 in stock will be created.", "All are inactive: activate them from the list after a review."]);
    });
    it("an import with some active, some skipped", () => {
        expect(productsSummaryLines(result({ products: 1, variants: 1, totalStock: 40, inactive: 0, skippedExisting: 1 }, false))).toEqual([
            "1 product with 1 variant and 40 in stock were created.",
            "1 product already exists and is skipped.",
        ]);
        expect(productsSummaryLines(result({ products: 3, inactive: 1 }))[1]).toBe("1 of them is inactive: activate it from the list after a review.");
    });
    it("nothing to create; an empty sheet", () => {
        expect(productsSummaryLines(result({ products: 0, skippedExisting: 2 }))).toEqual(["No product to create.", "2 products already exist and are skipped."]);
        expect(productsSummaryLines(result({ rows: 0 }))).toEqual(["The Products sheet has no rows."]);
    });
});

describe("productsTable", () => {
    it("one row per product; none when the check failed", () => {
        const lines = [{ rows: "2–5", key: "TEE", name: "Tee", category: "Clothing", variants: 4, stock: 40, price: "15.00–18.00", active: false }];
        expect(productsTable(result({ lines }))).toEqual({
            title: "Products to create (check them before you press Import)",
            headers: ["Rows", "Product", "Category", "Variants", "Stock", "Price", "Status"],
            rows: [["2–5", "Tee", "Clothing", "4", "40", "15.00–18.00", "Inactive"]],
        });
        expect(productsTable(result({ lines }, true, false))).toBeNull();
    });
});
