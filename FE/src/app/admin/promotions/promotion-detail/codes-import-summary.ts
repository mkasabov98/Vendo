import { CodesImportSummary } from "../../models/admin-promotions.models";
import { ImportResult } from "../../models/import.models";

// The texts of the "Issue codes from Excel" dialog (EXCEL-TEMPLATES-PLAN.md Phase 6), for a check ("will")
// or a finished import (past tense).
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function codesSummaryLines(result: ImportResult<CodesImportSummary>): string[] {
    const s = result.summary;
    if (!s) return [];
    const done = !result.dryRun && result.ok;
    const lines: string[] = [];
    if (s.rows === 0) return ["The file has no e-mails."];
    if (s.toIssue) lines.push(`${plural(s.toIssue, "customer")} ${done ? "got" : "will get"} a code of "${s.promotion}".`);
    else lines.push("Nobody gets a new code: everyone on the list already has one, or is skipped.");

    const skipped = [
        s.alreadyHave ? `${s.alreadyHave} already ${s.alreadyHave === 1 ? "has" : "have"} an unused code` : "",
        s.noAccount ? `${plural(s.noAccount, "e-mail")} without a customer account` : "",
        s.notCustomer ? `${plural(s.notCustomer, "admin account")}` : "",
        s.duplicates ? `${plural(s.duplicates, "repeated e-mail")}` : "",
    ].filter(Boolean);
    if (skipped.length) lines.push(`Skipped: ${skipped.join(", ")}.`);
    if (result.ok && !done && s.toIssue) lines.push("No e-mail is sent: customers see their code in My Discounts. After the import you can download the new codes.");
    return lines;
}
