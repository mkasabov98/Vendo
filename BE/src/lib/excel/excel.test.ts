import ExcelJS from "exceljs";
import { PassThrough } from "stream";
import { Response } from "express";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ColumnDef, toCellValue } from "./columns";
import { convert, fileKindOf, readSheet, readWorkbook } from "./read";
import { addListsSheet, addMetaSheet, addSheet, BAND_FILL, createBander, addTemplateHelp, datedFilename, protectExceptEditable, safeFilename, sendWorkbook, streamWorkbook, XLSX_MIME } from "./write";
import { hasErrors, problemsFromZod, sortAndCap } from "./zodToRows";

interface Row {
    name: string;
    qty: number | string;
    price: string;
    margin: number;
    at: Date;
    active: boolean;
}

const columns: ColumnDef<Row>[] = [
    { key: "name", header: "Name", kind: "text", required: true },
    { key: "qty", header: "Quantity", kind: "int", required: true },
    { key: "price", header: "Price", kind: "money" },
    { key: "margin", header: "Margin %", kind: "percent" },
    { key: "at", header: "Date (UTC)", kind: "date" },
    { key: "active", header: "Active", kind: "bool" },
];
const readColumns = columns as ColumnDef<never>[];

const at = new Date(Date.UTC(2026, 11, 29, 14, 30));

async function roundTrip(build: (wb: ExcelJS.Workbook) => void | Promise<void>): Promise<ExcelJS.Workbook> {
    const wb = new ExcelJS.Workbook();
    await build(wb);
    return readWorkbook(Buffer.from((await wb.xlsx.writeBuffer()) as ArrayBuffer));
}

// A sheet with the given header row and data rows, written as raw cell values.
const rawSheet = (headers: string[], rows: ExcelJS.CellValue[][]) => (wb: ExcelJS.Workbook) => {
    const ws = wb.addWorksheet("Data");
    ws.addRow(headers);
    rows.forEach((r) => ws.addRow(r));
};

describe("toCellValue", () => {
    it("writes DECIMAL strings as numbers, booleans as Yes/No, text never as a formula", () => {
        expect(toCellValue("money", "12.50")).toBe(12.5);
        expect(toCellValue("int", "abc")).toBeNull();
        expect(toCellValue("bool", true)).toBe("Yes");
        expect(toCellValue("bool", 0)).toBe("No");
        expect(toCellValue("date", "2026-12-29T14:30:00Z")).toEqual(at);
        expect(toCellValue("text", "=SUM(A1)")).toBe("=SUM(A1)");
        expect(toCellValue("text", null)).toBeNull();
    });
});

describe("write + read round trip", () => {
    it("keeps every kind of value", async () => {
        const wb = await roundTrip((wb) => {
            const sheet = addSheet(wb, "Data", columns);
            sheet.add({ name: "Tee", qty: 3, price: "12.50", margin: 40, at, active: true });
            sheet.add({ name: "=SUM(A1)", qty: 0, price: "0.99", margin: 0, at, active: false });
            sheet.done();
        });
        const { rows, problems } = readSheet(wb, "Data", readColumns, { maxRows: 10 });
        expect(problems).toEqual([]);
        expect(rows).toEqual([
            { rowNumber: 2, values: { name: "Tee", qty: 3, price: 12.5, margin: 40, at, active: true } },
            { rowNumber: 3, values: { name: "=SUM(A1)", qty: 0, price: 0.99, margin: 0, at, active: false } },
        ]);
        // Text that looks like a formula stays text
        const cell = wb.getWorksheet("Data")!.getCell("A3");
        expect(cell.type).toBe(ExcelJS.ValueType.String);
    });

    it("writes a bold, frozen header with filters and number formats", async () => {
        const wb = await roundTrip((wb) => addSheet(wb, "Data", columns).done());
        const ws = wb.getWorksheet("Data")!;
        expect(ws.getCell("A1").font?.bold).toBe(true);
        expect(ws.views[0]).toMatchObject({ state: "frozen", ySplit: 1 });
        expect(ws.autoFilter).toBeTruthy();
        expect(ws.getColumn(3).numFmt).toBe("#,##0.00");
    });
});

describe("readSheet", () => {
    it("finds columns by header (any order, any case), ignores extra columns and skips empty rows", async () => {
        const wb = await roundTrip(rawSheet(["my notes", "QUANTITY", " name "], [["x", 2, "A"], [], [null, null, null], ["y", 5, "B"]]));
        const { rows, problems } = readSheet(wb, "data", readColumns, { maxRows: 10 });
        expect(problems).toEqual([]);
        expect(rows.map((r) => [r.rowNumber, r.values])).toEqual([
            [2, { qty: 2, name: "A" }],
            [5, { qty: 5, name: "B" }],
        ]);
    });

    it("reports a missing required header, and a missing sheet", async () => {
        const wb = await roundTrip(rawSheet(["Name"], [["A"]]));
        expect(readSheet(wb, "Data", readColumns, { maxRows: 10 }).problems).toEqual([{ sheet: "Data", row: 1, column: "Quantity", message: 'The column "Quantity" is missing' }]);
        expect(readSheet(wb, "Other", readColumns, { maxRows: 10 }).problems[0].message).toMatch(/sheet "Other" is missing/);
    });

    it("reports bad and missing cells per row and column", async () => {
        const wb = await roundTrip(rawSheet(["Name", "Quantity", "Active"], [["A", "lots", "maybe"], ["", 2.5, "yes"], ["C", 1, ""]]));
        const { rows, problems } = readSheet(wb, "Data", readColumns, { maxRows: 10 });
        expect(problems).toEqual([
            { sheet: "Data", row: 2, column: "Quantity", message: "must be a number" },
            { sheet: "Data", row: 2, column: "Active", message: "must be Yes or No" },
            { sheet: "Data", row: 3, column: "Quantity", message: "must be a whole number" },
            { sheet: "Data", row: 3, column: "Name", message: "is required" },
        ]);
        expect(rows).toHaveLength(3);
    });

    it("reads rich text, formula results, hyperlinks, and numbers typed as text", async () => {
        const wb = await roundTrip(
            rawSheet(
                ["Name", "Quantity", "Price"],
                [
                    [{ richText: [{ text: "Blue " }, { text: "Tee", font: { bold: true } }] }, { formula: "1+1", result: 2 }, "1,250.50"],
                    [{ text: "Link", hyperlink: "https://example.com" }, " 12 ", 3],
                ],
            ),
        );
        const { rows, problems } = readSheet(wb, "Data", readColumns, { maxRows: 10 });
        expect(problems).toEqual([]);
        expect(rows.map((r) => r.values)).toEqual([
            { name: "Blue Tee", qty: 2, price: 1250.5 },
            { name: "Link", qty: 12, price: 3 },
        ]);
    });

    it("stops after maxRows", async () => {
        const wb = await roundTrip(rawSheet(["Name", "Quantity"], [["A", 1], ["B", 2], ["C", 3]]));
        const { rows, problems } = readSheet(wb, "Data", readColumns, { maxRows: 2 });
        expect(rows).toHaveLength(2);
        expect(problems).toEqual([{ sheet: "Data", row: 4, column: null, message: "Too many rows: at most 2 per file" }]);
    });
});

describe("convert", () => {
    it("accepts the usual ways of writing booleans, dates and percentages", () => {
        expect(convert("bool", "TRUE")).toEqual({ value: true });
        expect(convert("bool", 0)).toEqual({ value: false });
        expect(convert("date", "2026-12-29")).toEqual({ value: new Date("2026-12-29") });
        expect(convert("date", "29/12/2026")).toEqual({ problem: "must be a date (YYYY-MM-DD)" });
        expect(convert("percent", "15%")).toEqual({ value: 15 });
    });
});

describe("readWorkbook", () => {
    it("refuses a file that is not an .xlsx (ZIP) or is damaged", async () => {
        await expect(readWorkbook(Buffer.from("%PDF-1.7 ..."))).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/not a valid \.xlsx/) });
        await expect(readWorkbook(Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]))).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/could not be read/) });
    });
});

describe("templates", () => {
    it("adds dropdowns, header notes, a hidden lists sheet, protection and the file kind", async () => {
        const wb = await roundTrip(async (wb) => {
            const ranges = addListsSheet(wb, { Categories: ["Clothing", "Shoes"] });
            const template: ColumnDef<never>[] = [
                { key: "category", header: "Category", kind: "text", list: ranges.Categories, note: "Pick one" },
                { key: "active", header: "Active", kind: "bool", list: ["Yes", "No"], editable: true },
            ];
            const sheet = addSheet(wb, "Products", template);
            addTemplateHelp(sheet.sheet, template);
            await protectExceptEditable(sheet.sheet, template);
            addMetaSheet(wb, "vendo.test.v1");
        });
        expect(fileKindOf(wb)).toBe("vendo.test.v1");
        expect(wb.getWorksheet("Lists")!.state).toBe("veryHidden");
        expect(wb.getWorksheet("Lists")!.getCell("A3").value).toBe("Shoes");
        const ws = wb.getWorksheet("Products")!;
        expect(ws.getCell("A1").note).toBeTruthy();
        expect(ws.getCell("A2").dataValidation).toMatchObject({ type: "list", formulae: ["Lists!$A$2:$A$3"] });
        expect(ws.getCell("B2").dataValidation).toMatchObject({ type: "list", formulae: ['"Yes,No"'] });
        expect(ws.getCell("B5").protection?.locked).toBe(false); // editable column, below the data
        expect(ws.getCell("A5").protection?.locked).not.toBe(false);
    });

    it("fileKindOf is null for a workbook without Meta sheet", async () => {
        expect(fileKindOf(await roundTrip(rawSheet(["Name"], [])))).toBeNull();
    });
});

// A minimal Express response that collects what is written.
function fakeResponse() {
    const stream = new PassThrough();
    const chunks: Buffer[] = [];
    stream.on("data", (c: Buffer) => chunks.push(c));
    const headers: Record<string, string> = {};
    const res = Object.assign(stream, {
        headersSent: false,
        statusCode: 200,
        setHeader: (k: string, v: string) => void (headers[k.toLowerCase()] = v),
        removeHeader: (k: string) => void delete headers[k.toLowerCase()],
        status(code: number) {
            res.statusCode = code;
            return res;
        },
    });
    const origEnd = stream.end.bind(stream);
    (res as unknown as { end: (b?: Buffer) => void }).end = (b?: Buffer) => void (b ? origEnd(b) : origEnd());
    const finished = new Promise<Buffer>((resolve) => stream.on("end", () => resolve(Buffer.concat(chunks))));
    return { res: res as unknown as Response, headers, finished };
}

describe("sending", () => {
    it("sendWorkbook sets the download headers and sends a readable file", async () => {
        const { res, headers, finished } = fakeResponse();
        const wb = new ExcelJS.Workbook();
        addSheet(wb, "Data", columns).add({ name: "Tee", qty: 1, price: "2.00", margin: 1, at, active: true });
        await sendWorkbook(res, "orders 2026/12.xlsx", wb);
        expect(headers["content-type"]).toBe(XLSX_MIME);
        expect(headers["content-disposition"]).toBe('attachment; filename="orders_2026_12.xlsx"');
        expect(headers["cache-control"]).toBe("no-store");
        const read = await readWorkbook(await finished);
        expect(readSheet(read, "Data", readColumns, { maxRows: 5 }).rows[0].values.name).toBe("Tee");
    });

    it("streamWorkbook streams several sheets", async () => {
        const { res, finished } = fakeResponse();
        await streamWorkbook(res, "x.xlsx", async (wb) => {
            const a = addSheet(wb, "Data", columns);
            for (let i = 0; i < 1000; i++) a.add({ name: `P${i}`, qty: i, price: "1.00", margin: 0, at, active: true });
            a.done();
            const b = addSheet(wb, "Other", columns);
            b.add({ name: "Z", qty: 1, price: "1", margin: 0, at, active: false });
            b.done();
        });
        const read = await readWorkbook(await finished);
        expect(readSheet(read, "Data", readColumns, { maxRows: 5000 }).rows).toHaveLength(1000);
        expect(readSheet(read, "Other", readColumns, { maxRows: 5 }).rows[0].values).toMatchObject({ name: "Z", active: false });
        expect(read.getWorksheet("Data")!.getCell("E2").value).toEqual(at);
    });

    it("streamWorkbook removes the download headers when it fails before sending", async () => {
        const { res, headers } = fakeResponse();
        await expect(
            streamWorkbook(res, "x.xlsx", async () => {
                throw new Error("db down");
            }),
        ).rejects.toThrow("db down");
        expect(headers["content-disposition"]).toBeUndefined();
    });

    it("filenames are safe for the header", () => {
        expect(safeFilename('a "b"/c.xlsx')).toBe("a_b_c.xlsx");
        expect(datedFilename("orders")).toMatch(/^orders_\d{4}-\d{2}-\d{2}\.xlsx$/);
    });
});

describe("zodToRows", () => {
    it("maps issue paths to rows and columns, and sorts errors before warnings", () => {
        const schema = z.object({ variants: z.array(z.object({ sku: z.string().min(2) })) });
        const result = schema.safeParse({ variants: [{ sku: "ok" }, { sku: "x" }] });
        expect(result.success).toBe(false);
        const problems = problemsFromZod(result.error!, "Products", (path) => ({ row: 2 + Number(path[1]), column: path[2] === "sku" ? "SKU" : null }));
        expect(problems).toEqual([{ sheet: "Products", row: 3, column: "SKU", message: expect.any(String) }]);

        const sorted = sortAndCap([{ sheet: "Products", row: 2, column: null, message: "w", severity: "warning" }, ...problems, { sheet: "Products", row: 9, column: null, message: "e" }], 2);
        expect(sorted.problems.map((p) => p.row)).toEqual([3, 9]);
        expect(sorted.problemsTruncated).toBe(true);
        expect(hasErrors([{ sheet: "P", row: 2, column: null, message: "w", severity: "warning" }])).toBe(false);
    });
});

describe("createBander", () => {
    it("shades every other group: the first stays white, a group's rows share one shade", () => {
        const band = createBander<string>();
        const shades = ["A", "A", "B", "C", "C", "C", "D"].map((key) => {
            const row = new ExcelJS.Workbook().addWorksheet("x").getRow(2);
            band(key, 3)(row);
            return row.getCell(3).fill ? "grey" : "white";
        });
        expect(shades).toEqual(["white", "white", "grey", "white", "white", "white", "grey"]);
    });

    it("works on streamed rows (applied before the row is written)", async () => {
        // A, A white; B grey
        const stream = new PassThrough();
        const chunks: Buffer[] = [];
        stream.on("data", (c: Buffer) => chunks.push(c));
        const wb = new ExcelJS.stream.xlsx.WorkbookWriter({ stream, useStyles: true });
        const sheet = addSheet(wb, "Data", columns);
        const band = createBander<string>();
        for (const name of ["A", "A", "B"]) sheet.add({ name, qty: 1, price: "1", margin: 0, at, active: true }, band(name, columns.length));
        sheet.done();
        await wb.commit();
        const read = await readWorkbook(Buffer.concat(chunks));
        const ws = read.getWorksheet("Data")!;
        expect((ws.getCell("A3").fill as ExcelJS.FillPattern | undefined)?.fgColor?.argb).not.toBe(BAND_FILL.fgColor!.argb); // read back as pattern "none"
        expect((ws.getCell("A2").fill as ExcelJS.FillPattern | undefined)?.fgColor?.argb).not.toBe(BAND_FILL.fgColor!.argb);
        expect(ws.getCell("F4").fill).toMatchObject({ fgColor: { argb: BAND_FILL.fgColor!.argb } });
    });
});
