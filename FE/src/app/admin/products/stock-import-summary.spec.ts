import { StockImportSummary } from "../models/admin-products.models";
import { ImportResult } from "../models/import.models";
import { describeChange, stockChangeTable, stockSummaryLines } from "./stock-import-summary";

const summary = (s: Partial<StockImportSummary> = {}): StockImportSummary => ({
    rows: 10,
    changes: 3,
    added: 2,
    set: 1,
    unchanged: 1,
    blank: 6,
    productsAffected: 2,
    overwritten: 0,
    deactivated: [],
    inactiveWithStock: [],
    zeroedInCarts: { variants: 0, carts: 0 },
    lines: [],
    linesTruncated: false,
    ...s,
});
const result = (s: Partial<StockImportSummary>, dryRun = true, ok = true): ImportResult<StockImportSummary> => ({ dryRun, ok, summary: summary(s), problems: [] });

describe("stockSummaryLines", () => {
    it("a check says what will happen, and how", () => {
        expect(
            stockSummaryLines(
                result({
                    overwritten: 1,
                    deactivated: [{ id: 1, name: "Mug" }],
                    inactiveWithStock: [{ id: 2, name: "Tee" }],
                    zeroedInCarts: { variants: 1, carts: 4 },
                }),
            ),
        ).toEqual([
            "3 variants will change, in 2 products (2 by Add / remove, 1 by Set stock to).",
            "Not changed: 6 left blank, 1 already at that stock.",
            "1 variant whose stock changed since the export will be overwritten.",
            "1 product will become inactive (no stock left): Mug.",
            "1 inactive product will have stock but stay inactive: Tee. Activate them from the list.",
            "1 variant going to 0 is in 4 carts.",
        ]);
    });

    it("a finished import says what happened", () => {
        expect(stockSummaryLines(result({ changes: 1, added: 1, set: 0, productsAffected: 1, deactivated: [{ id: 1, name: "Mug" }] }, false))).toEqual([
            "1 variant changed, in 1 product (1 by Add / remove).",
            "Not changed: 6 left blank, 1 already at that stock.",
            "1 product became inactive (no stock left): Mug.",
        ]);
    });

    it("nothing to change, and a check with problems shows only the counts", () => {
        expect(stockSummaryLines(result({ changes: 0 }))).toEqual(["Nothing to change: both columns are blank, or the stock is already that number."]);
        expect(stockSummaryLines(result({ deactivated: [{ id: 1, name: "Mug" }] }, true, false))).toEqual([
            "3 variants will change, in 2 products (2 by Add / remove, 1 by Set stock to).",
            "Not changed: 6 left blank, 1 already at that stock.",
        ]);
    });

    it("long lists of products are shortened", () => {
        const many = Array.from({ length: 8 }, (_, i) => ({ id: i, name: `P${i}` }));
        expect(stockSummaryLines(result({ deactivated: many }))[2]).toBe("8 products will become inactive (no stock left): P0, P1, P2, P3, P4 and 3 more.");
    });
});

describe("the table of changes", () => {
    it("describeChange shows the before, the after and how", () => {
        expect(describeChange({ mode: "add", from: 60, to: 80 })).toBe("60 → 80 (+20)");
        expect(describeChange({ mode: "add", from: 60, to: 55 })).toBe("60 → 55 (-5)");
        expect(describeChange({ mode: "set", from: 60, to: 20 })).toBe("60 → 20 (set)");
    });

    it("one row per change; none when the check failed", () => {
        const lines = [
            { row: 2, sku: "P211", product: "Motivational Quote Poster Set A3", variant: null, mode: "add" as const, from: 60, to: 80 },
            { row: 5, sku: null, product: "Tee", variant: "Red / M", mode: "set" as const, from: 4, to: 10 },
        ];
        expect(stockChangeTable(result({ lines }))).toEqual({
            title: "Changes to make (check them before you press Import)",
            headers: ["Row", "SKU", "Product", "Stock"],
            rows: [
                ["2", "P211", "Motivational Quote Poster Set A3", "60 → 80 (+20)"],
                ["5", "—", "Tee (Red / M)", "4 → 10 (set)"],
            ],
            note: undefined,
        });
        expect(stockChangeTable(result({ lines }, true, false))).toBeNull();
        expect(stockChangeTable(result({ lines, linesTruncated: true, changes: 1500 }))?.note).toBe("Only the first 2 of 1500 changes are listed.");
    });
});
