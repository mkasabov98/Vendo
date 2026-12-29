import ExcelJS from "exceljs";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
    Object.assign(process.env, { DB_HOST: "127.0.0.1", DB_PORT: "1", DB_NAME: "test", DB_USER: "test", DB_PASSWORD: "test" });
});
vi.mock("./adminPromotions.service", () => ({ codeHolders: vi.fn(async () => new Set()), issueCodes: vi.fn() }));

import { User } from "../../models/user.model";
import { Promotion } from "../../models/promotion.model";
import { addMetaSheet } from "../../lib/excel/write";
import { readSheet } from "../../lib/excel/read";
import { codeHolders, CodeView, issueCodes } from "./adminPromotions.service";
import { buildCodesTemplate, buildCodesWorkbook, CODE_COLUMNS, codesFilename, describeTerms, importCodesFile } from "./codesExcel";

const promotion = { id: 7, name: "Spring Sale", codeKind: "personal", archivedAt: null };
const accounts = [
    { id: 1, email: "alice@shop.com", role: 0 },
    { id: 2, email: "Bob@Shop.com", role: 0 },
    { id: 3, email: "carol@shop.com", role: 0 },
    { id: 9, email: "admin@shop.com", role: 1 },
];

async function xlsx(rows: unknown[][], options: { sheet?: string; kind?: string } = {}): Promise<Buffer> {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet(options.sheet ?? "Customers");
    rows.forEach((r) => ws.addRow(r));
    if (options.kind) addMetaSheet(wb, options.kind);
    return Buffer.from((await wb.xlsx.writeBuffer()) as ArrayBuffer);
}

beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(Promotion, "findByPk").mockResolvedValue(promotion as never);
    vi.spyOn(User, "findAll").mockImplementation((async (options: { where: { email: Record<symbol, string[]> } }) => {
        const wanted = Object.values(options.where.email)[0] ?? Object.getOwnPropertySymbols(options.where.email).map((s) => (options.where.email as never)[s])[0];
        return accounts.filter((a) => (wanted as string[]).includes(a.email.toLowerCase()));
    }) as never);
    vi.mocked(codeHolders).mockReset().mockResolvedValue(new Set([3])); // carol already has a code
    vi.mocked(issueCodes).mockReset().mockResolvedValue({ issued: [{ userId: 1 }, { userId: 2 }], skipped: [] } as never);
});

const LIST = [["Email"], [" Alice@Shop.com "], ["bob@shop.com"], ["carol@shop.com"], ["alice@shop.com"], ["nobody@shop.com"], ["admin@shop.com"], [""]];

describe("importCodesFile", () => {
    it("check: who gets a code, who is skipped and why; nothing issued", async () => {
        const result = await importCodesFile(7, await xlsx(LIST), { dryRun: true });
        expect(result.ok).toBe(true); // skipped rows are warnings
        expect(result.summary).toEqual({ promotion: "Spring Sale", rows: 6, toIssue: 2, alreadyHave: 1, noAccount: 1, notCustomer: 1, duplicates: 1, issuedSince: null });
        expect(result.problems.map((p) => [p.row, p.message, p.severity])).toEqual([
            [5, "The same e-mail is also on row 2; skipped", "warning"],
            [6, "No customer account with this e-mail; skipped", "warning"],
            [7, "This is an admin account, not a customer; skipped", "warning"],
        ]);
        expect(vi.mocked(codeHolders).mock.calls[0]).toEqual([7, [1, 2, 3]]);
        expect(issueCodes).not.toHaveBeenCalled();
    });

    it("import: issues to the customers without a code, and says since when (for 'Download issued codes')", async () => {
        const before = Date.now();
        const result = await importCodesFile(7, await xlsx(LIST), { dryRun: false });
        expect(issueCodes).toHaveBeenCalledWith(7, [1, 2]);
        expect(result).toMatchObject({ ok: true, summary: { toIssue: 2 } });
        const since = new Date(result.summary.issuedSince!).getTime();
        expect(since).toBeLessThanOrEqual(before);
        expect(before - since).toBeLessThan(1000);
    });

    it("something that is not an e-mail is an error: nothing issued", async () => {
        const result = await importCodesFile(7, await xlsx([["Email"], ["alice@shop.com"], ["alice@"], ["call me"]]), { dryRun: false });
        expect(result.ok).toBe(false);
        expect(result.problems.map((p) => [p.row, p.column, p.message])).toEqual([
            [3, "Email", '"alice@" is not an e-mail address'],
            [4, "Email", '"call me" is not an e-mail address'],
        ]);
        expect(issueCodes).not.toHaveBeenCalled();
    });

    it("everyone already has a code: ok, nothing to issue", async () => {
        vi.mocked(codeHolders).mockResolvedValue(new Set([1, 2, 3]));
        const result = await importCodesFile(7, await xlsx([["Email"], ["alice@shop.com"], ["bob@shop.com"]]), { dryRun: false });
        expect(result).toMatchObject({ ok: true, summary: { toIssue: 0, alreadyHave: 2 } });
        expect(issueCodes).not.toHaveBeenCalled();
    });

    it("the customers export can be uploaded as it is", async () => {
        const file = await xlsx([["Customer ID", "Email", "Joined (UTC)"], [1, "alice@shop.com", new Date()]]);
        expect((await importCodesFile(7, file, { dryRun: true })).summary.toIssue).toBe(1);
    });

    it("refuses a file without an Email column, another Vendo file, and promotions that cannot issue codes", async () => {
        expect((await importCodesFile(7, await xlsx([["Name"], ["Alice"]]), { dryRun: true })).problems).toEqual([
            { sheet: "Customers", row: 1, column: "Email", message: 'The column "Email" is missing' },
        ]);
        await expect(importCodesFile(7, await xlsx([["Email"]], { kind: "vendo.stock.v2" }), { dryRun: true })).rejects.toMatchObject({ status: 400 });
        vi.mocked(Promotion.findByPk).mockResolvedValue({ ...promotion, codeKind: "shared" } as never);
        await expect(importCodesFile(7, await xlsx(LIST), { dryRun: true })).rejects.toMatchObject({ status: 409 });
        vi.mocked(Promotion.findByPk).mockResolvedValue({ ...promotion, archivedAt: new Date() } as never);
        await expect(importCodesFile(7, await xlsx(LIST), { dryRun: true })).rejects.toMatchObject({ status: 409 });
        vi.mocked(Promotion.findByPk).mockResolvedValue(null);
        await expect(importCodesFile(7, await xlsx(LIST), { dryRun: true })).rejects.toMatchObject({ status: 404 });
    });
});

describe("export and template", () => {
    const code = (c: Partial<CodeView>): CodeView => ({
        id: 1,
        code: "SPRING-7F3K2A",
        userId: 1,
        email: "alice@shop.com",
        issuedAt: new Date("2026-12-01T10:00:00Z"),
        expiresAt: new Date("2027-01-01T00:00:00Z"),
        uses: 0,
        lastOrderId: null,
        status: "available",
        terms: { discountType: "percent", percentOff: 10, amountOff: null, minSubtotal: null },
        ...c,
    });

    it("describeTerms", () => {
        expect(describeTerms({ discountType: "percent", percentOff: 10, amountOff: null, minSubtotal: null })).toBe("10%");
        expect(describeTerms({ discountType: "fixed", percentOff: null, amountOff: 5, minSubtotal: 50 })).toBe("5.00 off, min. order 50.00");
        expect(describeTerms(null)).toBe("");
    });

    it("one row per code", async () => {
        const wb = buildCodesWorkbook([code({}), code({ code: "SPRING-9ZZZZZ", status: "used", uses: 1, lastOrderId: 42 })]);
        const rows = readSheet(wb, "Codes", CODE_COLUMNS as never, { maxRows: 10 }).rows.map((r) => r.values);
        expect(rows).toEqual([
            { code: "SPRING-7F3K2A", email: "alice@shop.com", issuedAt: new Date("2026-12-01T10:00:00Z"), expiresAt: new Date("2027-01-01T00:00:00Z"), status: "Available", uses: 0, discount: "10%" },
            { code: "SPRING-9ZZZZZ", email: "alice@shop.com", issuedAt: new Date("2026-12-01T10:00:00Z"), expiresAt: new Date("2027-01-01T00:00:00Z"), status: "Used", uses: 1, lastOrderId: 42, discount: "10%" },
        ]);
    });

    it("the template: Email column with a note, instructions, file kind; filenames", () => {
        const wb = buildCodesTemplate({ name: "Spring Sale" });
        expect(wb.worksheets.map((w) => w.name)).toEqual(["Customers", "Instructions", "Meta"]);
        expect(wb.getWorksheet("Customers")!.getCell("A1").value).toBe("Email");
        expect(wb.getWorksheet("Customers")!.getCell("A1").note).toBeTruthy();
        expect(wb.getWorksheet("Meta")!.getCell("B1").value).toBe("vendo.promo-codes.v1");
        expect(codesFilename({ id: 7, name: "Spring Sale 20% — VIP!" })).toBe("promo_spring-sale-20-vip_codes.xlsx");
        expect(codesFilename({ id: 7, name: "???" }, "issued-codes")).toBe("promo_promotion-7_issued-codes.xlsx");
    });
});
