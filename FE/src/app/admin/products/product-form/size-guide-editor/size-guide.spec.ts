import { addColumn, addRow, editGuide, guidePayload, guideProblems, removeColumn, removeRow, starterGuide } from "./size-guide";

describe("size guide editing (PART2 Phase 3)", () => {
    it("starts with a row per size, or S / M / L", () => {
        expect(starterGuide(["XS", "S"]).rows).toEqual([["XS", "", "", ""], ["S", "", "", ""]]);
        expect(starterGuide([]).rows.map((r) => r[0])).toEqual(["S", "M", "L"]);
    });

    it("edits a copy: the saved guide is not changed", () => {
        const saved = { unit: "cm" as const, columns: ["Size", "Chest"], rows: [["S", "90"]], note: null };
        const g = editGuide(saved);
        g.rows[0][1] = "91";
        addColumn(g);
        expect(saved).toEqual({ unit: "cm", columns: ["Size", "Chest"], rows: [["S", "90"]], note: null });
        expect(g.rows[0]).toEqual(["S", "91", ""]);
    });

    it("adds and removes rows and columns, keeping every row as wide as the columns; never below one", () => {
        const g = starterGuide(["S"]);
        addRow(g);
        removeColumn(g, 1);
        expect(g.columns).toEqual(["Size", "Waist", "Length"]);
        expect(g.rows.every((r) => r.length === 3)).toBeTrue();
        removeRow(g, 0);
        removeRow(g, 0);
        expect(g.rows.length).toBe(1);
        removeColumn(g, 0);
        removeColumn(g, 0);
        removeColumn(g, 0);
        expect(g.columns.length).toBe(1);
    });

    it("checks headings, empty tables and lengths; the payload is trimmed without empty rows", () => {
        const g = starterGuide(["S", "M"]);
        g.columns[1] = " ";
        expect(guideProblems(g)).toEqual(["Every column needs a heading."]);
        g.columns[1] = "Chest ";
        g.rows[0][1] = " 88–94 ";
        g.rows.push(["", "", "", ""]);
        expect(guideProblems(g)).toEqual([]);
        expect(guidePayload(g)).toEqual({ unit: "cm", columns: ["Size", "Chest", "Waist", "Length"], rows: [["S", "88–94", "", ""], ["M", "", "", ""]], note: null });
        g.rows = [["", "", "", ""]];
        g.note = "x".repeat(501);
        expect(guideProblems(g)).toEqual(["Fill in at least one row.", "The note is at most 500 characters."]);
    });
});
