import { z } from "zod";
import { decimal, id, idParams, nonEmptyString } from "./common.schemas";

// Admin promotions API (PROMOTIONS-PLAN.md 5 and 6). Admins send dollars and percentages;
// the service stores integer cents and basis points. Field-by-field checks are here; rules that
// involve several fields or the stored promotion (e.g. "fixed amount needs a minimum order",
// "locked after the first use") are checked in services/promotions/adminPromotions.service.ts.

const isoDate = z
    .string()
    .refine((s) => !Number.isNaN(Date.parse(s)), "must be a date/time (ISO 8601)")
    .transform((s) => new Date(s));
const nullableDate = z.union([z.null(), isoDate]);
const nullableInt = (min: number, max: number) => z.union([z.null(), z.number().int().min(min).max(max)]);
const nullableMoney = z.union([z.null(), decimal(0.01, 1_000_000)]);

export const CODE_PATTERN = /^[A-Za-z0-9-]+$/;
const sharedCode = z.string().trim().min(3, "must be at least 3 characters").max(32).regex(CODE_PATTERN, "only letters, digits and -");
const codePrefix = z.union([z.null(), z.literal(""), z.string().trim().max(20).regex(CODE_PATTERN, "only letters, digits and -")]);

const promotionFields = {
    name: nonEmptyString(120),
    description: nonEmptyString(255),
    codeKind: z.enum(["shared", "personal"]),
    code: sharedCode, // shared promotions
    codePrefix, // personal promotions, e.g. "VIP-"
    discountType: z.enum(["percent", "fixed"]),
    percentOff: z.union([z.null(), decimal(1, 90)]), // 1–90 %
    amountOff: nullableMoney, // dollars
    maxDiscount: nullableMoney, // cap for percent discounts
    minSubtotal: nullableMoney, // C1 — required for fixed amounts
    minItems: nullableInt(1, 1000), // C4
    firstOrderOnly: z.boolean(), // C2
    audience: z.enum(["all", "new", "inactive", "top_spenders"]), // C5
    audienceDays: nullableInt(1, 3650),
    audienceMinSpent: nullableMoney,
    totalLimit: nullableInt(1, 10_000_000),
    perCustomerLimit: z.number().int().min(1).max(1000),
    startsAt: nullableDate,
    endsAt: nullableDate,
    validityDays: nullableInt(1, 3650), // personal codes
    showInMyDiscounts: z.boolean(),
};

// POST /app/admin/promotions
export const createPromotionSchema = z.strictObject({
    ...promotionFields,
    code: sharedCode.optional(),
    codePrefix: codePrefix.optional(),
    percentOff: promotionFields.percentOff.optional(),
    amountOff: promotionFields.amountOff.optional(),
    maxDiscount: promotionFields.maxDiscount.optional(),
    minSubtotal: promotionFields.minSubtotal.optional(),
    minItems: promotionFields.minItems.optional(),
    firstOrderOnly: promotionFields.firstOrderOnly.optional(),
    audience: promotionFields.audience.optional(),
    audienceDays: promotionFields.audienceDays.optional(),
    audienceMinSpent: promotionFields.audienceMinSpent.optional(),
    totalLimit: promotionFields.totalLimit.optional(),
    perCustomerLimit: promotionFields.perCustomerLimit.optional(),
    startsAt: promotionFields.startsAt.optional(),
    endsAt: promotionFields.endsAt.optional(),
    validityDays: promotionFields.validityDays.optional(),
    showInMyDiscounts: promotionFields.showInMyDiscounts.optional(),
    publish: z.boolean().optional(), // true = live (at startsAt); false/absent = draft
});

// PATCH /app/admin/promotions/:id — any subset of the fields
export const updatePromotionSchema = z.strictObject(promotionFields).partial();

// POST /app/admin/promotions/margin-impact — the money terms of the form being edited
export const marginImpactSchema = z.strictObject({
    discountType: promotionFields.discountType,
    percentOff: promotionFields.percentOff.optional(),
    amountOff: promotionFields.amountOff.optional(),
    maxDiscount: promotionFields.maxDiscount.optional(),
    minSubtotal: promotionFields.minSubtotal.optional(),
});

// POST /app/admin/promotions/:id/codes — issue personal codes to customers
export const issueCodesSchema = z.strictObject({
    userIds: z.array(id).min(1, "select at least one customer").max(500),
});

const page = z
    .string()
    .regex(/^\d+$/)
    .transform(Number)
    .pipe(z.number().int().min(1).max(100_000));

// GET /app/admin/promotions
export const listPromotionsQuery = z.object({
    status: z.enum(["all", "draft", "scheduled", "active", "paused", "expired", "exhausted", "archived"]).optional(),
    kind: z.enum(["all", "shared", "personal"]).optional(),
    type: z.enum(["all", "percent", "fixed"]).optional(),
    search: z.string().trim().max(100).optional(),
    sortBy: z.enum(["createdAt", "name", "used", "revenue", "endsAt"]).optional(),
    sortDir: z.enum(["asc", "desc"]).optional(),
    pageNumber: page.optional(),
    itemsPerPage: page.pipe(z.number().max(100)).optional(),
});

// GET /app/admin/promotions/:id/codes
export const listCodesQuery = z.object({
    search: z.string().trim().max(100).optional(),
    status: z.enum(["all", "available", "used", "expired"]).optional(),
    pageNumber: page.optional(),
    itemsPerPage: page.pipe(z.number().max(100)).optional(),
});

// GET /app/admin/promotions/:id/codes/export (EXCEL-TEMPLATES-PLAN.md Phase 6): the code table's filters, or
// issuedSince = the codes an import just issued ("Download issued codes")
export const exportCodesQuery = z.object({
    search: z.string().trim().max(100).optional(),
    status: z.enum(["all", "available", "used", "expired"]).optional(),
    issuedSince: z.iso.datetime({ offset: true }).transform((value) => new Date(value)).optional(),
});

// POST /app/admin/promotions/:id/codes/import
export const importCodesQuery = z.object({ dryRun: z.enum(["true", "false"]).optional() });

// GET /app/admin/promotions/:id/stats
export const statsQuery = z.object({
    from: isoDate.optional(),
    to: isoDate.optional(),
});

export const promotionIdParams = idParams("id");
