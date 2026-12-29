import { describe, expect, it } from "vitest";
import { categorySizeGuideSchema, sizeGuideSchema } from "./sizeGuide.schemas";

const guide = { unit: "cm", columns: ["Size", "Chest"], rows: [["S", "88–94"], ["M", ""]], note: "Measured flat." };
const problems = (body: unknown, schema = sizeGuideSchema as typeof sizeGuideSchema | typeof categorySizeGuideSchema) => {
    const r = schema.safeParse(body);
    return r.success ? [] : r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
};

describe("size guide validation", () => {
    it("accepts a table (empty cells allowed, unit may be null, note optional)", () => {
        expect(problems(guide)).toEqual([]);
        expect(problems({ ...guide, unit: null, note: undefined })).toEqual([]);
        expect(problems({ sizeGuide: null }, categorySizeGuideSchema)).toEqual([]);
    });

    it("rejects rows that do not fit the columns, empty rows and headings, limits and extra fields", () => {
        expect(problems({ ...guide, rows: [["S"]] })).toEqual(["rows.0: must have 2 cells (one per column)"]);
        expect(problems({ ...guide, rows: [["", " "]] })).toEqual(["rows.0: is empty"]);
        expect(problems({ ...guide, columns: ["Size", " "] })).toEqual(["columns.1: every column needs a heading"]);
        expect(problems({ ...guide, rows: [] })).toEqual(["rows: needs at least one row"]);
        expect(problems({ ...guide, columns: Array(13).fill("c"), rows: [Array(13).fill("x")] })).toHaveLength(1);
        expect(problems({ ...guide, rows: Array(31).fill(["S", "1"]) })).toHaveLength(1);
        expect(problems({ ...guide, rows: [["S", "x".repeat(31)]] })).toEqual(["rows.0.1: at most 30 characters"]);
        expect(problems({ ...guide, note: "x".repeat(501) })).toHaveLength(1);
        expect(problems({ ...guide, unit: "mm" })).toHaveLength(1);
        expect(problems({ ...guide, html: "<b>" })).toHaveLength(1);
    });
});
