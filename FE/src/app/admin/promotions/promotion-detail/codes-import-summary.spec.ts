import { CodesImportSummary } from "../../models/admin-promotions.models";
import { ImportResult } from "../../models/import.models";
import { codesSummaryLines } from "./codes-import-summary";

const result = (s: Partial<CodesImportSummary>, dryRun = true, ok = true): ImportResult<CodesImportSummary> => ({
    dryRun,
    ok,
    problems: [],
    summary: { promotion: "Spring Sale", rows: 10, toIssue: 6, alreadyHave: 1, noAccount: 2, notCustomer: 0, duplicates: 1, issuedSince: null, ...s },
});

describe("codesSummaryLines", () => {
    it("a check: who will get a code, who is skipped, and that no e-mail is sent", () => {
        expect(codesSummaryLines(result({}))).toEqual([
            '6 customers will get a code of "Spring Sale".',
            "Skipped: 1 already has an unused code, 2 e-mails without a customer account, 1 repeated e-mail.",
            "No e-mail is sent: customers see their code in My Discounts. After the import you can download the new codes.",
        ]);
    });

    it("after the import", () => {
        expect(codesSummaryLines(result({ toIssue: 1, alreadyHave: 0, noAccount: 0, duplicates: 0 }, false))).toEqual(['1 customer got a code of "Spring Sale".']);
    });

    it("nobody new, or an empty file", () => {
        expect(codesSummaryLines(result({ toIssue: 0, alreadyHave: 3, noAccount: 0, duplicates: 0 }))).toEqual([
            "Nobody gets a new code: everyone on the list already has one, or is skipped.",
            "Skipped: 3 already have an unused code.",
        ]);
        expect(codesSummaryLines(result({ rows: 0 }))).toEqual(["The file has no e-mails."]);
    });
});
