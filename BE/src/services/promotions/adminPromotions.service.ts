import { Op, QueryTypes, UniqueConstraintError } from "sequelize";
import sequelize from "../../config/database";
import { OrderStatuses } from "../../enums/order-enums.enum";
import { UserRoles } from "../../enums/user-enums.enum";
import { BadRequestError, ConflictError, NotFoundError } from "../../errors/AppError";
import { DiscountCode } from "../../models/discountCode.model";
import { DiscountRedemption } from "../../models/discountRedemption.model";
import { Promotion, PromotionCreationAttributes } from "../../models/promotion.model";
import { Product } from "../../models/product.model";
import { ProductVariant } from "../../models/productVariant.model";
import { effectivePrice } from "../catalog/pricing";
import { User } from "../../models/user.model";
import { fromCents, toCents } from "../cartTotals.service";
import { generateCode, issuePersonalCode, normalizeCode } from "./codes";
import { toSqlUtc } from "../../utils/sqlDate";

// Admin side of promotions (PROMOTIONS-PLAN.md sections 5 and 6).
// The API speaks dollars and percentages; the database stores cents and basis points.

export type PromotionStatus = "draft" | "scheduled" | "active" | "paused" | "expired" | "exhausted" | "archived";

// Fields as the admin API sends / receives them (see validation/promotion.schemas.ts)
export interface PromotionInput {
    name?: string;
    description?: string;
    codeKind?: "shared" | "personal";
    code?: string;
    codePrefix?: string | null;
    discountType?: "percent" | "fixed";
    percentOff?: number | null;
    amountOff?: number | null;
    maxDiscount?: number | null;
    minSubtotal?: number | null;
    minItems?: number | null;
    firstOrderOnly?: boolean;
    audience?: "all" | "new" | "inactive" | "top_spenders";
    audienceDays?: number | null;
    audienceMinSpent?: number | null;
    totalLimit?: number | null;
    perCustomerLimit?: number;
    startsAt?: Date | null;
    endsAt?: Date | null;
    validityDays?: number | null;
    showInMyDiscounts?: boolean;
}

type FieldError = { path: string; message: string };

const COMPLETED = [OrderStatuses.Paid, OrderStatuses.Shipped, OrderStatuses.Delivered];
const ACTIVE = ["reserved", "consumed"];

const centsOrNull = (v: number | null | undefined) => (v === null || v === undefined ? null : toCents(v));
const dollarsOrNull = (v: number | null) => (v === null ? null : fromCents(v));

// ── Conversion ───────────────────────────────────────────────────────────────

// Only the fields present in the input (for PATCH)
function toDbFields(input: PromotionInput): Partial<PromotionCreationAttributes> {
    const out: Partial<PromotionCreationAttributes> = {};
    const copy = <K extends keyof PromotionInput & keyof PromotionCreationAttributes>(k: K) => {
        if (input[k] !== undefined) (out as Record<string, unknown>)[k] = input[k];
    };
    (["name", "description", "codeKind", "discountType", "minItems", "firstOrderOnly", "audience", "audienceDays", "totalLimit",
        "perCustomerLimit", "startsAt", "endsAt", "validityDays", "showInMyDiscounts"] as const).forEach(copy);
    if (input.codePrefix !== undefined) out.codePrefix = input.codePrefix ? normalizeCode(input.codePrefix) : null;
    if (input.percentOff !== undefined) out.percentBp = input.percentOff === null ? null : Math.round(input.percentOff * 100);
    if (input.amountOff !== undefined) out.amountOffCents = centsOrNull(input.amountOff);
    if (input.maxDiscount !== undefined) out.maxDiscountCents = centsOrNull(input.maxDiscount);
    if (input.minSubtotal !== undefined) out.minSubtotalCents = centsOrNull(input.minSubtotal);
    if (input.audienceMinSpent !== undefined) out.audienceMinSpentCents = centsOrNull(input.audienceMinSpent);
    return out;
}

// Clears fields that do not apply to the chosen type/kind/audience, so stale values cannot
// come back into effect (e.g. a cap left over after switching from percent to fixed).
function normalise(s: PromotionCreationAttributes): PromotionCreationAttributes {
    const out = { ...s };
    if (out.discountType === "percent") out.amountOffCents = null;
    if (out.discountType === "fixed") { out.percentBp = null; out.maxDiscountCents = null; }
    if (out.codeKind === "shared") { out.codePrefix = null; out.validityDays = null; }
    if (out.codeKind === "personal") out.showInMyDiscounts = false; // owners always see their personal codes
    if (out.audience === "all" || !out.audience) { out.audienceDays = null; out.audienceMinSpentCents = null; }
    if (out.audience === "new" || out.audience === "inactive") out.audienceMinSpentCents = null;
    if (out.audience === "top_spenders") out.audienceDays = null;
    return out;
}

// Rules across fields (PROMOTIONS-PLAN.md 6.1). Errors block saving; warnings are shown.
function checkState(s: PromotionCreationAttributes, code: string | null): { errors: FieldError[]; warnings: string[] } {
    const errors: FieldError[] = [];
    const warnings: string[] = [];
    const err = (path: string, message: string) => errors.push({ path, message });

    if (s.discountType === "percent") {
        if (s.percentBp === null || s.percentBp === undefined) err("percentOff", "is required for a percentage discount");
    } else {
        if (!s.amountOffCents) err("amountOff", "is required for a fixed-amount discount");
        if (!s.minSubtotalCents) err("minSubtotal", "is required for a fixed-amount discount");
        else if (s.amountOffCents && s.minSubtotalCents <= s.amountOffCents) err("minSubtotal", "must be higher than the discount amount");
        else if (s.amountOffCents && s.amountOffCents * 2 > s.minSubtotalCents) {
            warnings.push(`The discount is more than half of the minimum order (${fmt(s.amountOffCents)} off ${fmt(s.minSubtotalCents)}).`);
        }
    }
    if (s.codeKind === "shared" && !code) err("code", "is required for a shared code");
    if (s.codeKind === "personal" && !s.validityDays) err("validityDays", "is required for personal codes (days each code stays valid)");
    if (s.startsAt && s.endsAt && s.endsAt <= s.startsAt) err("endsAt", "must be after the start");
    if ((s.audience === "new" || s.audience === "inactive") && !s.audienceDays) err("audienceDays", "is required for this customer group");
    if (s.audience === "top_spenders" && !s.audienceMinSpentCents) err("audienceMinSpent", "is required for top spenders");
    return { errors, warnings };
}

const fmt = (cents: number) => `$${(cents / 100).toFixed(2)}`;

function throwIfErrors(errors: FieldError[]) {
    if (errors.length) {
        const first = errors[0];
        throw new BadRequestError(`Invalid request: ${first.path} - ${first.message}`, { errors });
    }
}

// ── Status and usage ─────────────────────────────────────────────────────────

interface Usage {
    used: number; // reserved + consumed (counts against limits)
    anyUse: number; // usage rows of any status (locks fields)
    paidOrders: number; // consumed, order not cancelled
    revenueCents: number;
    discountCents: number;
}
const NO_USAGE: Usage = { used: 0, anyUse: 0, paidOrders: 0, revenueCents: 0, discountCents: 0 };

async function loadUsage(promotionIds?: number[]): Promise<Map<number, Usage>> {
    const rows = await sequelize.query<{ promotionId: number; used: string; anyUse: string; paidOrders: string; revenue: string; discountCents: string }>(
        `SELECT r.promotionId,
                SUM(r.status IN (:active)) AS used,
                COUNT(*) AS anyUse,
                SUM(r.status = 'consumed' AND o.status IN (:completed)) AS paidOrders,
                SUM(CASE WHEN r.status = 'consumed' AND o.status IN (:completed) THEN o.totalAmount ELSE 0 END) AS revenue,
                SUM(CASE WHEN r.status = 'consumed' AND o.status IN (:completed) THEN r.discountCents ELSE 0 END) AS discountCents
           FROM DiscountRedemptions r JOIN Orders o ON o.id = r.orderId
          ${promotionIds ? "WHERE r.promotionId IN (:ids)" : ""}
          GROUP BY r.promotionId`,
        { replacements: { active: ACTIVE, completed: COMPLETED, ids: promotionIds ?? [0] }, type: QueryTypes.SELECT },
    );
    return new Map(
        rows.map((r) => [
            Number(r.promotionId),
            {
                used: Number(r.used),
                anyUse: Number(r.anyUse),
                paidOrders: Number(r.paidOrders),
                revenueCents: toCents(r.revenue ?? 0),
                discountCents: Number(r.discountCents),
            },
        ]),
    );
}

export function derivePromotionStatus(p: Promotion, used: number, now = new Date()): PromotionStatus {
    if (p.archivedAt) return "archived";
    if (!p.publishedAt) return "draft";
    if (p.endsAt && now >= new Date(p.endsAt)) return "expired";
    if (p.totalLimit !== null && used >= p.totalLimit) return "exhausted";
    if (p.isPaused) return "paused";
    if (p.startsAt && now < new Date(p.startsAt)) return "scheduled";
    return "active";
}

// Live status of several promotions at once (banners use it to decide what to show)
export async function promotionStatuses(promotions: Promotion[], now = new Date()): Promise<Map<number, PromotionStatus>> {
    if (!promotions.length) return new Map();
    const usage = await loadUsage(promotions.map((p) => p.id));
    return new Map(promotions.map((p) => [p.id, derivePromotionStatus(p, usage.get(p.id)?.used ?? 0, now)]));
}

// ── API shape ────────────────────────────────────────────────────────────────

type PromotionWithCodes = Promotion & { codes?: DiscountCode[] };

async function codeInfo(promotionIds: number[]): Promise<Map<number, { code: string | null; codesIssued: number }>> {
    if (!promotionIds.length) return new Map();
    const rows = await sequelize.query<{ promotionId: number; n: string; code: string | null }>(
        `SELECT promotionId, COUNT(*) AS n, MIN(CASE WHEN userId IS NULL THEN code END) AS code
           FROM DiscountCodes WHERE promotionId IN (:ids) GROUP BY promotionId`,
        { replacements: { ids: promotionIds }, type: QueryTypes.SELECT },
    );
    return new Map(rows.map((r) => [Number(r.promotionId), { code: r.code, codesIssued: Number(r.n) }]));
}

function toApi(p: PromotionWithCodes, usage: Usage, codes: { code: string | null; codesIssued: number } | undefined, now = new Date()) {
    return {
        id: p.id,
        systemKey: p.systemKey,
        isSystem: p.systemKey !== null,
        name: p.name,
        description: p.description,
        codeKind: p.codeKind,
        code: p.codeKind === "shared" ? (codes?.code ?? null) : null,
        codePrefix: p.codePrefix,
        codesIssued: p.codeKind === "personal" ? (codes?.codesIssued ?? 0) : null,
        discountType: p.discountType,
        percentOff: p.percentBp === null ? null : p.percentBp / 100,
        amountOff: dollarsOrNull(p.amountOffCents),
        maxDiscount: dollarsOrNull(p.maxDiscountCents),
        minSubtotal: dollarsOrNull(p.minSubtotalCents),
        minItems: p.minItems,
        firstOrderOnly: !!p.firstOrderOnly,
        audience: p.audience,
        audienceDays: p.audienceDays,
        audienceMinSpent: dollarsOrNull(p.audienceMinSpentCents),
        totalLimit: p.totalLimit,
        perCustomerLimit: p.perCustomerLimit,
        startsAt: p.startsAt,
        endsAt: p.endsAt,
        validityDays: p.validityDays,
        showInMyDiscounts: !!p.showInMyDiscounts,
        publishedAt: p.publishedAt,
        isPaused: !!p.isPaused,
        archivedAt: p.archivedAt,
        status: derivePromotionStatus(p, usage.used, now),
        usage: {
            used: usage.used,
            totalLimit: p.totalLimit,
            paidOrders: usage.paidOrders,
            revenue: fromCents(usage.revenueCents),
            discountGiven: fromCents(usage.discountCents),
        },
        // Fields that can no longer change once customers used the promotion (PROMOTIONS-PLAN.md 6.2)
        locked: {
            code: usage.anyUse > 0,
            codeKind: usage.anyUse > 0 || p.systemKey !== null,
            discountType: usage.anyUse > 0,
        },
        createdAt: p.createdAt,
        updatedAt: p.updatedAt,
    };
}

async function loadOne(id: number) {
    const p = await Promotion.findByPk(id);
    if (!p) throw new NotFoundError("Promotion not found");
    const [usage, codes] = await Promise.all([loadUsage([id]), codeInfo([id])]);
    return toApi(p, usage.get(id) ?? NO_USAGE, codes.get(id));
}

// ── List ─────────────────────────────────────────────────────────────────────

export interface ListQuery {
    status?: string;
    kind?: string;
    type?: string;
    search?: string;
    sortBy?: "createdAt" | "name" | "used" | "revenue" | "endsAt";
    sortDir?: "asc" | "desc";
    pageNumber?: number;
    itemsPerPage?: number;
}

// Status is derived (dates, pause, usage), so filtering/sorting happens here rather than in SQL.
// A shop has tens to hundreds of promotions, which is cheap to load at once.
export async function listPromotions(q: ListQuery) {
    const where: Record<string | symbol, unknown> = {};
    if (q.kind && q.kind !== "all") where.codeKind = q.kind;
    if (q.type && q.type !== "all") where.discountType = q.type;
    const all = await Promotion.findAll({ where });
    const ids = all.map((p) => p.id);
    const [usage, codes] = await Promise.all([loadUsage(ids.length ? ids : undefined), codeInfo(ids)]);
    const now = new Date();
    let rows = all.map((p) => toApi(p, usage.get(p.id) ?? NO_USAGE, codes.get(p.id), now));

    const search = q.search?.toUpperCase();
    if (search) rows = rows.filter((r) => r.name.toUpperCase().includes(search) || (r.code ?? "").includes(search) || (r.codePrefix ?? "").includes(search));
    // "all" hides archived promotions; they are listed with status=archived
    rows = rows.filter((r) => (q.status && q.status !== "all" ? r.status === q.status : r.status !== "archived"));

    const dir = q.sortDir === "asc" ? 1 : -1;
    const key = q.sortBy ?? "createdAt";
    const value = (r: (typeof rows)[number]) =>
        key === "used" ? r.usage.used : key === "revenue" ? r.usage.revenue : key === "name" ? r.name.toLowerCase()
        : key === "endsAt" ? (r.endsAt ? +new Date(r.endsAt) : Infinity) : +new Date(r.createdAt);
    rows.sort((a, b) => {
        // The built-in Welcome promotion stays on top
        if (a.isSystem !== b.isSystem) return a.isSystem ? -1 : 1;
        const va = value(a), vb = value(b);
        return (va < vb ? -1 : va > vb ? 1 : 0) * dir;
    });

    const pageNumber = q.pageNumber ?? 1;
    const itemsPerPage = q.itemsPerPage ?? 20;
    const statusCounts = all.reduce<Record<string, number>>((acc, p) => {
        const s = derivePromotionStatus(p, usage.get(p.id)?.used ?? 0, now);
        acc[s] = (acc[s] ?? 0) + 1;
        return acc;
    }, {});
    return {
        data: rows.slice((pageNumber - 1) * itemsPerPage, pageNumber * itemsPerPage),
        meta: { totalItems: rows.length, pageNumber, itemsPerPage, totalPages: Math.ceil(rows.length / itemsPerPage), statusCounts },
    };
}

export const getPromotion = loadOne;

// ── Create / update ──────────────────────────────────────────────────────────

const DEFAULTS: Partial<PromotionCreationAttributes> = {
    codePrefix: null, percentBp: null, amountOffCents: null, maxDiscountCents: null, minSubtotalCents: null, minItems: null,
    firstOrderOnly: false, audience: "all", audienceDays: null, audienceMinSpentCents: null, totalLimit: null,
    perCustomerLimit: 1, startsAt: null, endsAt: null, validityDays: null, showInMyDiscounts: false,
};

export async function createPromotion(input: PromotionInput & { publish?: boolean }, adminId: number) {
    const state = normalise({ ...DEFAULTS, ...toDbFields(input) } as PromotionCreationAttributes);
    const code = state.codeKind === "shared" && input.code ? normalizeCode(input.code) : null;
    const { errors, warnings } = checkState(state, code);
    throwIfErrors(errors);

    const id = await sequelize.transaction(async (t) => {
        const p = await Promotion.create(
            { ...state, publishedAt: input.publish ? new Date() : null, createdBy: adminId, updatedBy: adminId },
            { transaction: t },
        );
        if (code) await createSharedCode(code, p.id, t);
        return p.id;
    });
    return { promotion: await loadOne(id), warnings };
}

async function createSharedCode(code: string, promotionId: number, transaction: import("sequelize").Transaction) {
    try {
        await DiscountCode.create({ code, promotionId }, { transaction });
    } catch (err) {
        if (err instanceof UniqueConstraintError) throw new ConflictError(`The code ${code} already exists.`, { errors: [{ path: "code", message: "already exists" }] });
        throw err;
    }
}

// Money terms and conditions: changing them after customers used the promotion is allowed, with a warning
const TERMS_FIELDS = ["percentBp", "amountOffCents", "maxDiscountCents", "minSubtotalCents", "minItems", "firstOrderOnly",
    "audience", "audienceDays", "audienceMinSpentCents"] as const;

const EDITABLE = ["name", "description", "codeKind", "codePrefix", "discountType", "percentBp", "amountOffCents", "maxDiscountCents",
    "minSubtotalCents", "minItems", "firstOrderOnly", "audience", "audienceDays", "audienceMinSpentCents", "totalLimit",
    "perCustomerLimit", "startsAt", "endsAt", "validityDays", "showInMyDiscounts"] as const;

export async function updatePromotion(id: number, input: PromotionInput, adminId: number) {
    const p = await Promotion.findByPk(id);
    if (!p) throw new NotFoundError("Promotion not found");
    if (p.archivedAt) throw new ConflictError("Archived promotions cannot be edited. Duplicate it instead.");
    const usage = (await loadUsage([id])).get(id) ?? NO_USAGE;
    const used = usage.anyUse > 0;
    const currentCode = p.codeKind === "shared" ? (await DiscountCode.findOne({ where: { promotionId: id, userId: null } }))?.code ?? null : null;

    const changes = toDbFields(input);
    const newCode = input.code !== undefined ? normalizeCode(input.code) : currentCode;

    // Locked fields (PROMOTIONS-PLAN.md 6.2)
    const locked: FieldError[] = [];
    if (changes.codeKind !== undefined && changes.codeKind !== p.codeKind && (used || p.systemKey)) {
        locked.push({ path: "codeKind", message: p.systemKey ? "cannot change for the built-in promotion" : "cannot change after customers used this promotion" });
    }
    if (changes.discountType !== undefined && changes.discountType !== p.discountType && used) {
        locked.push({ path: "discountType", message: "cannot change after customers used this promotion" });
    }
    if (newCode !== currentCode && used) locked.push({ path: "code", message: "cannot change after customers used it" });
    if (locked.length) throw new ConflictError(`${locked[0].path} ${locked[0].message}. Duplicate the promotion to use different values.`, { errors: locked });

    const state = normalise({ ...p.get(), ...changes } as PromotionCreationAttributes);
    const { errors, warnings } = checkState(state, state.codeKind === "shared" ? newCode : null);
    if (state.totalLimit !== null && state.totalLimit !== undefined && state.totalLimit < usage.used) {
        errors.push({ path: "totalLimit", message: `cannot be lower than the uses so far (${usage.used})` });
    }
    throwIfErrors(errors);

    const termsChanged = TERMS_FIELDS.some((f) => state[f] !== p.get(f));
    if (used && termsChanged) {
        warnings.push("Orders already paid keep their discount. Carts holding this code are re-checked against the new terms.");
    }
    // W1: personal codes keep the money terms they were issued with — relevant as soon as codes exist, used or not
    const MONEY_FIELDS = ["percentBp", "amountOffCents", "maxDiscountCents", "minSubtotalCents", "minItems", "validityDays"] as const;
    if (p.codeKind === "personal" && MONEY_FIELDS.some((f) => state[f] !== p.get(f))) {
        const issued = await DiscountCode.count({ where: { promotionId: id } });
        if (issued > 0) {
            warnings.push(`Codes already issued (${issued}) keep the terms they were issued with; the new terms apply to codes issued from now on.`);
        }
    }

    await sequelize.transaction(async (t) => {
        // Only editable fields: id, systemKey, publish/pause/archive state and audit fields are never taken from `state`
        const patch = Object.fromEntries(EDITABLE.map((k) => [k, state[k] ?? null]));
        await p.update({ ...patch, updatedBy: adminId }, { transaction: t });
        if (state.codeKind === "shared") {
            if (currentCode && newCode && newCode !== currentCode) {
                try {
                    await DiscountCode.update({ code: newCode }, { where: { promotionId: id, userId: null }, transaction: t });
                } catch (err) {
                    if (err instanceof UniqueConstraintError) throw new ConflictError(`The code ${newCode} already exists.`, { errors: [{ path: "code", message: "already exists" }] });
                    throw err;
                }
            } else if (!currentCode && newCode) {
                await createSharedCode(newCode, id, t); // switched from personal to shared before any use
            }
        } else if (currentCode) {
            await DiscountCode.destroy({ where: { promotionId: id, userId: null }, transaction: t }); // switched to personal before any use
        }
    });
    return { promotion: await loadOne(id), warnings };
}

// ── Actions ──────────────────────────────────────────────────────────────────

async function mustFind(id: number) {
    const p = await Promotion.findByPk(id);
    if (!p) throw new NotFoundError("Promotion not found");
    return p;
}

export async function publishPromotion(id: number, adminId: number) {
    const p = await mustFind(id);
    if (p.archivedAt) throw new ConflictError("Archived promotions cannot be published.");
    if (!p.publishedAt) await p.update({ publishedAt: new Date(), updatedBy: adminId });
    return loadOne(id);
}

export async function setPaused(id: number, paused: boolean, adminId: number) {
    const p = await mustFind(id);
    if (p.archivedAt) throw new ConflictError("Archived promotions cannot be paused or resumed.");
    await p.update({ isPaused: paused, updatedBy: adminId });
    return loadOne(id);
}

export async function archivePromotion(id: number, adminId: number) {
    const p = await mustFind(id);
    if (p.systemKey) throw new ConflictError("The built-in Welcome promotion cannot be archived. Pause it instead.");
    if (!p.archivedAt) await p.update({ archivedAt: new Date(), updatedBy: adminId });
    return loadOne(id);
}

// Deleting is only for mistakes: a promotion customers used is archived instead (keeps order history).
export async function deletePromotion(id: number) {
    const p = await mustFind(id);
    if (p.systemKey) throw new ConflictError("The built-in Welcome promotion cannot be deleted.");
    const uses = await DiscountRedemption.count({ where: { promotionId: id } });
    if (uses > 0) throw new ConflictError("This promotion has been used in orders and cannot be deleted. Archive it instead.");
    await sequelize.transaction(async (t) => {
        await DiscountCode.destroy({ where: { promotionId: id }, transaction: t }); // carts holding a code lose it (FK SET NULL)
        await p.destroy({ transaction: t });
    });
}

export async function duplicatePromotion(id: number, adminId: number) {
    const p = await mustFind(id);
    const src = p.get();
    const copy: PromotionCreationAttributes = {
        ...DEFAULTS,
        ...Object.fromEntries(Object.entries(src).filter(([k]) => !["id", "systemKey", "publishedAt", "isPaused", "archivedAt", "createdAt", "updatedAt", "createdBy", "updatedBy"].includes(k))),
        name: `Copy of ${src.name}`.slice(0, 120),
        codeKind: src.codeKind,
        discountType: src.discountType,
        description: src.description,
        createdBy: adminId,
        updatedBy: adminId,
    } as PromotionCreationAttributes;
    const newId = await sequelize.transaction(async (t) => {
        const created = await Promotion.create(copy, { transaction: t });
        if (copy.codeKind === "shared") {
            const original = (await DiscountCode.findOne({ where: { promotionId: id, userId: null }, transaction: t }))?.code ?? "PROMO";
            // A free code based on the original, e.g. XMAS20-3F9A (the admin can rename it before publishing)
            for (let attempt = 0; ; attempt++) {
                const candidate = normalizeCode(`${original.slice(0, 27)}-${generateCode(null).slice(0, 4)}`);
                if (!(await DiscountCode.findOne({ where: { code: candidate }, transaction: t }))) {
                    await DiscountCode.create({ code: candidate, promotionId: created.id }, { transaction: t });
                    break;
                }
                if (attempt > 5) throw new Error("Could not generate a free code");
            }
        }
        return created.id;
    });
    return loadOne(newId);
}

// ── Codes ────────────────────────────────────────────────────────────────────

type CodeFilters = { search?: string; status?: string; issuedSince?: Date };

// WHERE for a promotion's codes, shared by the code list and its Excel export
function codesFilter(id: number, q: CodeFilters) {
    const conditions = ["dc.promotionId = :id"];
    const repl: Record<string, unknown> = { id, active: ACTIVE };
    if (q.search) {
        conditions.push("(dc.code LIKE :search OR u.email LIKE :search)");
        repl.search = `%${q.search}%`;
    }
    // status: used = has a paid use; expired = past its own expiry; available = neither
    const usedExpr = "EXISTS (SELECT 1 FROM DiscountRedemptions r WHERE r.discountCodeId = dc.id AND r.status = 'consumed')";
    if (q.status === "used") conditions.push(usedExpr);
    if (q.status === "expired") conditions.push(`NOT ${usedExpr} AND dc.expirationDate IS NOT NULL AND dc.expirationDate <= UTC_TIMESTAMP()`);
    if (q.status === "available") conditions.push(`NOT ${usedExpr} AND (dc.expirationDate IS NULL OR dc.expirationDate > UTC_TIMESTAMP())`);
    // issued since: the codes an import just issued ("Download issued codes")
    if (q.issuedSince) {
        conditions.push("dc.createdAt >= :issuedSince");
        repl.issuedSince = toSqlUtc(q.issuedSince);
    }
    return { where: conditions.join(" AND "), repl };
}

const CODE_COLUMNS_SQL = `dc.id, dc.code, dc.userId, u.email, dc.createdAt AS issuedAt, dc.expirationDate AS expiresAt,
                dc.discountType, dc.percentBp, dc.amountOffCents, dc.minSubtotalCents,
                (SELECT COUNT(*) FROM DiscountRedemptions r WHERE r.discountCodeId = dc.id AND r.status IN (:active)) AS uses,
                (SELECT MAX(r.orderId) FROM DiscountRedemptions r WHERE r.discountCodeId = dc.id AND r.status = 'consumed') AS lastOrderId`;

function toCodeView(r: Record<string, unknown>, now = Date.now()) {
    const expired = r.expiresAt && new Date(r.expiresAt as string).getTime() <= now;
    const terms = r.discountType
        ? {
              discountType: r.discountType as string,
              percentOff: r.percentBp === null ? null : Number(r.percentBp) / 100,
              amountOff: r.amountOffCents === null ? null : Number(r.amountOffCents) / 100,
              minSubtotal: r.minSubtotalCents === null ? null : Number(r.minSubtotalCents) / 100,
          }
        : null;
    return {
        id: r.id as number,
        code: r.code as string,
        userId: r.userId as number | null,
        email: (r.email as string | null) ?? null,
        issuedAt: r.issuedAt as Date,
        expiresAt: r.expiresAt as Date | null,
        uses: Number(r.uses),
        lastOrderId: (r.lastOrderId as number | null) ?? null,
        status: (r.lastOrderId ? "used" : expired ? "expired" : "available") as "used" | "expired" | "available",
        terms, // personal codes: the terms they were issued with (W1)
    };
}
export type CodeView = ReturnType<typeof toCodeView>;

export async function listCodes(id: number, q: { search?: string; status?: string; pageNumber?: number; itemsPerPage?: number }) {
    const p = await mustFind(id);
    const pageNumber = q.pageNumber ?? 1;
    const itemsPerPage = q.itemsPerPage ?? 20;
    const { where, repl } = codesFilter(id, q);

    const [{ n }] = await sequelize.query<{ n: string }>(
        `SELECT COUNT(*) AS n FROM DiscountCodes dc LEFT JOIN Users u ON u.id = dc.userId WHERE ${where}`,
        { replacements: repl, type: QueryTypes.SELECT },
    );
    const rows = await sequelize.query<Record<string, unknown>>(
        `SELECT ${CODE_COLUMNS_SQL}
           FROM DiscountCodes dc LEFT JOIN Users u ON u.id = dc.userId
          WHERE ${where}
          ORDER BY dc.createdAt DESC, dc.id DESC
          LIMIT :limit OFFSET :offset`,
        { replacements: { ...repl, limit: itemsPerPage, offset: (pageNumber - 1) * itemsPerPage }, type: QueryTypes.SELECT },
    );
    const now = Date.now();
    return {
        data: rows.map((r) => toCodeView(r, now)),
        meta: { totalItems: Number(n), pageNumber, itemsPerPage, totalPages: Math.ceil(Number(n) / itemsPerPage), codeKind: p.codeKind },
    };
}

// Every code matching the filters (the Excel export, EXCEL-TEMPLATES-PLAN.md Phase 6), newest first.
// Throws a 400 above `max`.
export async function allCodes(id: number, q: CodeFilters, max: number) {
    const p = await mustFind(id);
    const { where, repl } = codesFilter(id, q);
    const [{ n }] = await sequelize.query<{ n: string }>(
        `SELECT COUNT(*) AS n FROM DiscountCodes dc LEFT JOIN Users u ON u.id = dc.userId WHERE ${where}`,
        { replacements: repl, type: QueryTypes.SELECT },
    );
    if (Number(n) > max) {
        throw new BadRequestError(`Too many codes to export (${n}). Narrow the search or the status to ${max.toLocaleString("en-US")} or fewer.`, { code: "EXPORT_TOO_LARGE", total: Number(n) });
    }
    const rows = await sequelize.query<Record<string, unknown>>(
        `SELECT ${CODE_COLUMNS_SQL}
           FROM DiscountCodes dc LEFT JOIN Users u ON u.id = dc.userId
          WHERE ${where}
          ORDER BY dc.createdAt DESC, dc.id DESC`,
        { replacements: repl, type: QueryTypes.SELECT },
    );
    const now = Date.now();
    return { promotion: p, codes: rows.map((r) => toCodeView(r, now)) };
}

// The customers (of `userIds`) who hold a code of this promotion they can still use: not expired and not
// used in a paid order. They are skipped when codes are issued (also by the Excel import).
export async function codeHolders(promotionId: number, userIds: number[]): Promise<Set<number>> {
    if (userIds.length === 0) return new Set();
    const existing = await DiscountCode.findAll({
        where: { promotionId, userId: userIds, [Op.or]: [{ expirationDate: null }, { expirationDate: { [Op.gt]: new Date() } }] },
    });
    const consumed = new Set(
        (await DiscountRedemption.findAll({ where: { promotionId, userId: userIds, status: "consumed" }, attributes: ["discountCodeId"] })).map((r) => r.discountCodeId),
    );
    return new Set(existing.filter((c) => !consumed.has(c.id)).map((c) => c.userId as number));
}

// Personal codes for selected customers (they see them in My Discounts). Customers who already
// hold a usable code of this promotion are skipped, so issuing twice does not double their codes.
export async function issueCodes(id: number, userIds: number[]) {
    const p = await mustFind(id);
    if (p.codeKind !== "personal") throw new ConflictError("Personal codes can only be issued for promotions with personal codes.");
    if (p.archivedAt) throw new ConflictError("Archived promotions cannot issue codes.");
    const unique = [...new Set(userIds)];
    const users = await User.findAll({ where: { id: unique }, attributes: ["id", "email", "role"] });
    const byId = new Map(users.map((u) => [u.id, u]));
    const holding = await codeHolders(id, unique);

    const issued: { userId: number; email: string; code: string; expiresAt: Date | null }[] = [];
    const skipped: { userId: number; reason: string }[] = [];
    await sequelize.transaction(async (t) => {
        for (const userId of unique) {
            const u = byId.get(userId);
            if (!u) { skipped.push({ userId, reason: "not_found" }); continue; }
            if (u.role !== UserRoles.User) { skipped.push({ userId, reason: "not_a_customer" }); continue; }
            if (holding.has(userId)) { skipped.push({ userId, reason: "already_has_code" }); continue; }
            const c = await issuePersonalCode(p, userId, { transaction: t });
            issued.push({ userId, email: u.email, code: c.code, expiresAt: c.expirationDate });
        }
    });
    return { issued, skipped };
}

// ── Stats ────────────────────────────────────────────────────────────────────

export async function promotionStats(id: number, range: { from?: Date; to?: Date }) {
    const p = await mustFind(id);
    const from = range.from ?? new Date(p.createdAt);
    const to = range.to ?? new Date();
    const repl = { id, from: toSqlUtc(from), to: toSqlUtc(to), completed: COMPLETED };

    // Paid orders that used this promotion (cancelled/refunded ones excluded)
    const [totals] = await sequelize.query<{ orders: string; revenue: string | null; discountCents: string | null; newCustomers: string | null }>(
        `SELECT COUNT(*) AS orders, SUM(o.totalAmount) AS revenue, SUM(r.discountCents) AS discountCents,
                SUM(NOT EXISTS (SELECT 1 FROM Orders prev WHERE prev.userId = o.userId AND prev.status IN (:completed)
                                 AND prev.createdAt < o.createdAt)) AS newCustomers
           FROM DiscountRedemptions r JOIN Orders o ON o.id = r.orderId
          WHERE r.promotionId = :id AND r.status = 'consumed' AND o.status IN (:completed)
            AND o.createdAt BETWEEN :from AND :to`,
        { replacements: repl, type: QueryTypes.SELECT },
    );
    // Average order value of the shop's other paid orders in the same period, for comparison
    const [others] = await sequelize.query<{ n: string; avg: string | null }>(
        `SELECT COUNT(*) AS n, AVG(o.totalAmount) AS avg FROM Orders o
          WHERE o.status IN (:completed) AND o.createdAt BETWEEN :from AND :to
            AND NOT EXISTS (SELECT 1 FROM DiscountRedemptions r WHERE r.orderId = o.id AND r.promotionId = :id AND r.status = 'consumed')`,
        { replacements: repl, type: QueryTypes.SELECT },
    );
    const perDay = await sequelize.query<{ day: string; uses: string; revenue: string }>(
        `SELECT DATE(o.createdAt) AS day, COUNT(*) AS uses, SUM(o.totalAmount) AS revenue
           FROM DiscountRedemptions r JOIN Orders o ON o.id = r.orderId
          WHERE r.promotionId = :id AND r.status = 'consumed' AND o.status IN (:completed) AND o.createdAt BETWEEN :from AND :to
          GROUP BY DATE(o.createdAt) ORDER BY day`,
        { replacements: repl, type: QueryTypes.SELECT },
    );
    const recent = await sequelize.query<Record<string, unknown>>(
        `SELECT o.id, u.email, o.status, o.totalAmount, r.discountCents, r.status AS useStatus, dc.code, o.createdAt
           FROM DiscountRedemptions r JOIN Orders o ON o.id = r.orderId JOIN Users u ON u.id = o.userId
           JOIN DiscountCodes dc ON dc.id = r.discountCodeId
          WHERE r.promotionId = :id ORDER BY o.createdAt DESC, o.id DESC LIMIT 20`,
        { replacements: { id }, type: QueryTypes.SELECT },
    );

    const orders = Number(totals?.orders ?? 0);
    const revenue = Number(totals?.revenue ?? 0);
    return {
        range: { from, to },
        orders,
        revenue: Math.round(revenue * 100) / 100,
        discountGiven: fromCents(Number(totals?.discountCents ?? 0)),
        averageOrderValue: orders ? Math.round((revenue / orders) * 100) / 100 : null,
        averageOrderValueOthers: others?.avg ? Math.round(Number(others.avg) * 100) / 100 : null,
        newCustomers: Number(totals?.newCustomers ?? 0),
        returningCustomers: orders - Number(totals?.newCustomers ?? 0),
        perDay: perDay.map((d) => ({ day: typeof d.day === "string" ? d.day.slice(0, 10) : new Date(d.day).toISOString().slice(0, 10), uses: Number(d.uses), revenue: Number(d.revenue) })),
        recentOrders: recent.map((r) => ({
            orderId: r.id,
            email: r.email,
            orderStatus: Number(r.status),
            total: Number(r.totalAmount),
            discount: Number(r.discountCents) / 100,
            use: r.useStatus,
            code: r.code,
            createdAt: r.createdAt,
        })),
    };
}

// ── Margin warning ───────────────────────────────────────────────────────────

// Which active products would sell below their supply cost with these terms (warning only).
//   percent: each product bought on its own, cap considered: price - min(price × pct, cap) < supply
//   fixed:   worst case at the minimum order: effective pct = amount / minimum order
export async function marginImpact(terms: { discountType: "percent" | "fixed"; percentOff?: number | null; amountOff?: number | null; maxDiscount?: number | null; minSubtotal?: number | null }) {
    let pct: number;
    let cap: number | null = null;
    if (terms.discountType === "percent") {
        pct = (terms.percentOff ?? 0) / 100;
        cap = terms.maxDiscount ?? null;
    } else {
        if (!terms.amountOff || !terms.minSubtotal) return { effectivePercent: null, belowCost: 0, totalActive: 0, products: [] };
        pct = Math.min(1, terms.amountOff / terms.minSubtotal);
    }
    // Per variant: variants have their own price and supply cost (e.g. XXL). A product is listed once,
    // with its worst variant; the variant label is added when the product has options.
    const products = await Product.findAll({
        where: { isActive: true },
        attributes: ["id", "name", "supplyPrice", "margin"],
        include: [{ model: ProductVariant, as: "variants", where: { isActive: true, archivedAt: null }, attributes: ["id", "supplyPrice", "margin", "finalPrice"] }],
    });
    const worstPerProduct = products.map((p) => {
        const rows = (p.get("variants") as ProductVariant[]).map((v) => {
            const price = Number(v.finalPrice);
            const supplyPrice = effectivePrice(p, v).supplyPrice;
            const discount = cap !== null ? Math.min(price * pct, cap) : price * pct;
            const after = Math.round((price - discount) * 100) / 100;
            return { id: p.id, variantId: v.id, name: p.name, finalPrice: price, supplyPrice, priceAfter: after, lossPerUnit: Math.round((supplyPrice - after) * 100) / 100 };
        });
        return rows.sort((a, b) => b.lossPerUnit - a.lossPerUnit)[0];
    });
    const below = worstPerProduct.filter((x) => x && x.priceAfter < x.supplyPrice).sort((a, b) => b.lossPerUnit - a.lossPerUnit);
    return {
        effectivePercent: Math.round(pct * 10000) / 100,
        belowCost: below.length,
        totalActive: products.length,
        products: below.slice(0, 10),
    };
}
