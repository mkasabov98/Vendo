import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
    Object.assign(process.env, { DB_HOST: "127.0.0.1", DB_PORT: "1", DB_NAME: "test", DB_USER: "test", DB_PASSWORD: "test" });
});

import { loadOptionFilters, matchingVariantSql, parseOptionSelection, productMatchesSql } from "./filters";

describe("option filter parameter", () => {
    it("parses a selection, trimming and dropping empty lists and duplicates", () => {
        expect(parseOptionSelection(undefined)).toEqual({});
        expect(parseOptionSelection('{"Size":["M"," L ","M"],"Color":[]," Fit ":["Slim"]}')).toEqual({ Size: ["M", "L"], Fit: ["Slim"] });
    });

    it("rejects what is not a small { name: [values] } object", () => {
        for (const bad of ["{", "[]", '"M"', '{"Size":"M"}', '{"Size":[1]}', '{" ":["M"]}', '{"a":["x"],"b":["x"],"c":["x"],"d":["x"]}',
            JSON.stringify({ Size: Array.from({ length: 31 }, (_, i) => `v${i}`) }), JSON.stringify({ Size: ["x".repeat(51)] })]) {
            expect(parseOptionSelection(bad)).toBeNull();
        }
        expect(parseOptionSelection(["a", "b"])).toBeNull(); // repeated parameter
    });
});

describe("option filter SQL", () => {
    it("one EXISTS per option on the same in-stock variant; Colour also matches Color; values escaped", () => {
        const sql = productMatchesSql({ Colour: ["Red", "O'Brien"], Size: ["m"] })!;
        expect(sql).toContain("fv.productId = `Product`.`id` AND fv.isActive = 1 AND fv.archivedAt IS NULL AND fv.stock > 0");
        expect(sql.match(/EXISTS/g)).toHaveLength(3);
        expect(sql).toContain("LOWER(o0.name) IN ('color', 'colour', 'colours', 'colors')");
        expect(sql).toContain("LOWER(ov0.value) IN ('red', 'o\\'brien')");
        expect(sql).toContain("LOWER(ov1.value) IN ('m')");
        expect(productMatchesSql({})).toBeNull();
        expect(matchingVariantSql({ Size: ["M"] })).toContain("IF(COUNT(*) = 1, MIN(mv.id), NULL)");
    });

    it("no categories: no filters (no query)", async () => {
        expect(await loadOptionFilters([], null, {})).toEqual([]);
    });
});
