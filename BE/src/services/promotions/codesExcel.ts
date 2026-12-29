import ExcelJS from "exceljs";
import { BadRequestError, ConflictError, NotFoundError } from "../../errors/AppError";
import { ColumnDef } from "../../lib/excel/columns";
import { fileKindOf, readSheet, readWorkbook, RowProblem } from "../../lib/excel/read";
import { addMetaSheet, addSheet, addTemplateHelp, safeFilename } from "../../lib/excel/write";
import { hasErrors, sortAndCap } from "../../lib/excel/zodToRows";
import { UserRoles } from "../../enums/user-enums.enum";
import { User } from "../../models/user.model";
import { Promotion } from "../../models/promotion.model";
import { CodeView, codeHolders, issueCodes } from "./adminPromotions.service";
import { Op } from "sequelize";

// Promotion personal codes in Excel (EXCEL-TEMPLATES-PLAN.md, Phase 6):
//   export   the codes of a promotion (as the code table: search, status; or issued since a moment)
//   template one "Email" column
//   import   issue codes to the customers of a list of e-mails. Check first (nothing is issued), then import.
// Issuing codes sends no e-mail: customers see them in My Discounts. Customers who already hold a usable
// code of the promotion are skipped (as by the "Issue codes" button), so importing a list twice is harmless.

export const MAX_EXPORT_CODES = 50_000;
export const MAX_IMPORT_EMAILS = 5_000;
export const CODES_FILE_KIND = "vendo.promo-codes.v1";
const SHEET = "Customers";

// ── Export ───────────────────────────────────────────────────────────────────────────────────────

// "10%", "5.00 off", "10%, min. order 50.00"
export function describeTerms(terms: CodeView["terms"]): string {
    if (!terms) return "";
    const value = terms.discountType === "percent" ? `${terms.percentOff}%` : `${(terms.amountOff ?? 0).toFixed(2)} off`;
    return terms.minSubtotal ? `${value}, min. order ${terms.minSubtotal.toFixed(2)}` : value;
}

const STATUS_LABELS = { available: "Available", used: "Used", expired: "Expired" } as const;

export const CODE_COLUMNS: ColumnDef<CodeView>[] = [
    { key: "code", header: "Code", kind: "text", width: 20 },
    { key: "email", header: "Customer email", kind: "text", width: 32 },
    { key: "issuedAt", header: "Issued (UTC)", kind: "date" },
    { key: "expiresAt", header: "Expires (UTC)", kind: "date" },
    { key: "status", header: "Status", kind: "text", width: 11, get: (c) => STATUS_LABELS[c.status] },
    { key: "uses", header: "Uses", kind: "int", width: 7 },
    { key: "lastOrderId", header: "Last order ID", kind: "int", width: 12 },
    { key: "discount", header: "Discount", kind: "text", width: 26, get: (c) => describeTerms(c.terms) },
];

export function buildCodesWorkbook(codes: CodeView[]): ExcelJS.Workbook {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = "Vendo";
    const sheet = addSheet(workbook, "Codes", CODE_COLUMNS);
    codes.forEach((c) => sheet.add(c));
    return workbook;
}

// "promo_spring-sale_codes.xlsx"
export const codesFilename = (promotion: Pick<Promotion, "name" | "id">, suffix = "codes") => {
    const slug = promotion.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || `promotion-${promotion.id}`;
    return safeFilename(`promo_${slug}_${suffix}.xlsx`);
};

// ── Template ─────────────────────────────────────────────────────────────────────────────────────

const EMAIL_COLUMN: ColumnDef<never> = {
    key: "email",
    header: "Email",
    kind: "text",
    width: 40,
    requiredHeader: true,
    // The customers export ("Customers" sheet, "Email" column) can be uploaded as it is
    aliases: ["E-mail", "Email address", "Customer email"],
    note: "One customer e-mail per row. Customers without an account, admin accounts and customers who already have an unused code are skipped.",
};

export function buildCodesTemplate(promotion: Pick<Promotion, "name">): ExcelJS.Workbook {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = "Vendo";
    const sheet = addSheet(workbook, SHEET, [EMAIL_COLUMN]);
    addTemplateHelp(sheet.sheet, [EMAIL_COLUMN]);
    const help = workbook.addWorksheet("Instructions");
    help.getColumn(1).width = 110;
    [
        `Issue personal codes of "${promotion.name}" to a list of customers`,
        "",
        "1. In the Customers sheet, put one customer e-mail per row in the Email column (paste a list, e.g. from your newsletter tool).",
        "   The customers export (Users > Customers > Export) can also be uploaded as it is: it has an Email column.",
        "2. Upload the file on the promotion's page: Import from Excel. 'Check file' shows who will get a code and changes nothing.",
        "3. 'Import' issues the codes. Customers see them in My Discounts (no e-mail is sent): use 'Download issued codes' for a mail merge.",
        "",
        "Skipped (listed by the check): e-mails without a customer account, admin accounts, and customers who already have",
        "an unused code of this promotion. So uploading the same list twice does not give anyone a second code.",
    ].forEach((line, i) => (help.getCell(i + 1, 1).value = line));
    help.getCell(1, 1).font = { bold: true, size: 13 };
    addMetaSheet(workbook, CODES_FILE_KIND);
    return workbook;
}

// ── Import ───────────────────────────────────────────────────────────────────────────────────────

// Simple on purpose: something@something.tld. The account lookup decides the rest.
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface CodesImportSummary {
    promotion: string;
    rows: number; // non-empty rows
    toIssue: number; // customers who get a code (dry run) / got one (import)
    alreadyHave: number; // skipped: already hold an unused code
    noAccount: number; // skipped: no account with this e-mail
    notCustomer: number; // skipped: admin accounts
    duplicates: number; // skipped: the same e-mail on an earlier row
    issuedSince: string | null; // after an import: for "Download issued codes"
}

export interface CodesImportResult {
    dryRun: boolean;
    ok: boolean;
    summary: CodesImportSummary;
    problems: RowProblem[];
    problemsTruncated: boolean;
}

// The promotion must be able to issue personal codes (the same rules as issueCodes)
export async function codesPromotion(id: number): Promise<Promotion> {
    const p = await Promotion.findByPk(id);
    if (!p) throw new NotFoundError("Promotion not found");
    if (p.codeKind !== "personal") throw new ConflictError("Personal codes can only be issued for promotions with personal codes.");
    if (p.archivedAt) throw new ConflictError("Archived promotions cannot issue codes.");
    return p;
}

export async function importCodesFile(promotionId: number, buffer: Buffer, options: { dryRun: boolean }): Promise<CodesImportResult> {
    const promotion = await codesPromotion(promotionId);
    const workbook = await readWorkbook(buffer);
    const kind = fileKindOf(workbook);
    if (kind && kind !== CODES_FILE_KIND) {
        throw new BadRequestError("This is not a list of customer e-mails. Download the template on the promotion's page (Import from Excel).", { code: "WRONG_FILE_KIND" });
    }
    const sheetName = workbook.getWorksheet(SHEET) ? SHEET : ((workbook.worksheets.find((s) => s.state === "visible") ?? workbook.worksheets[0])?.name ?? SHEET);
    const read = readSheet(workbook, sheetName, [EMAIL_COLUMN], { maxRows: MAX_IMPORT_EMAILS });

    const summary: CodesImportSummary = { promotion: promotion.name, rows: read.rows.length, toIssue: 0, alreadyHave: 0, noAccount: 0, notCustomer: 0, duplicates: 0, issuedSince: null };
    const problems: RowProblem[] = [...read.problems];
    const result = (): CodesImportResult => ({ dryRun: options.dryRun, ok: !hasErrors(problems), summary, ...sortAndCap(problems) });
    if (hasErrors(problems) && read.rows.length === 0) return result();

    // 1. Rows -> e-mails (format, duplicates)
    const problem = (row: number, message: string, severity?: "warning") => problems.push({ sheet: sheetName, row, column: "Email", message, ...(severity ? { severity } : {}) });
    const firstRow = new Map<string, number>();
    const emails: { row: number; email: string }[] = [];
    for (const { rowNumber: row, values } of read.rows) {
        const email = String(values.email ?? "").trim().toLowerCase();
        if (!email) continue;
        if (!EMAIL.test(email)) {
            problem(row, `"${String(values.email).trim()}" is not an e-mail address`);
            continue;
        }
        const first = firstRow.get(email);
        if (first !== undefined) {
            summary.duplicates++;
            problem(row, `The same e-mail is also on row ${first}; skipped`, "warning");
            continue;
        }
        firstRow.set(email, row);
        emails.push({ row, email });
    }

    // 2. E-mails -> customers (skipped with a warning: no account, admin account)
    const users = emails.length
        ? await User.findAll({ where: { email: { [Op.in]: emails.map((e) => e.email) } }, attributes: ["id", "email", "role"] })
        : [];
    const byEmail = new Map(users.map((u) => [u.email.trim().toLowerCase(), u]));
    const customers: { row: number; userId: number }[] = [];
    for (const { row, email } of emails) {
        const user = byEmail.get(email);
        if (!user) {
            summary.noAccount++;
            problem(row, "No customer account with this e-mail; skipped", "warning");
        } else if (user.role !== UserRoles.User) {
            summary.notCustomer++;
            problem(row, "This is an admin account, not a customer; skipped", "warning");
        } else customers.push({ row, userId: user.id });
    }

    // 3. Who already holds a usable code (skipped, counted; not listed one by one: re-uploading a list is normal)
    const holders = await codeHolders(promotion.id, customers.map((c) => c.userId));
    const toIssue = customers.filter((c) => !holders.has(c.userId));
    summary.alreadyHave = customers.length - toIssue.length;
    summary.toIssue = toIssue.length;

    if (options.dryRun || hasErrors(problems) || toIssue.length === 0) return result();

    // 4. Issue, in one transaction (issueCodes checks the holders again inside it, so a code issued by someone
    //    else meanwhile is skipped, not doubled). Seconds are dropped: "issued since" must include this second.
    const startedAt = new Date(Math.floor(Date.now() / 1000) * 1000);
    const issued = await issueCodes(promotion.id, toIssue.map((c) => c.userId));
    summary.toIssue = issued.issued.length;
    summary.alreadyHave += issued.skipped.filter((s) => s.reason === "already_has_code").length;
    summary.issuedSince = startedAt.toISOString();
    return result();
}
