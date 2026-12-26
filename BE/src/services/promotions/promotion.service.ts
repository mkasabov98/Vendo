import { Op, QueryTypes, Transaction } from "sequelize";
import sequelize from "../../config/database";
import { OrderStatuses } from "../../enums/order-enums.enum";
import { DiscountCode } from "../../models/discountCode.model";
import { DiscountRedemption } from "../../models/discountRedemption.model";
import { Promotion } from "../../models/promotion.model";
import { User } from "../../models/user.model";
import { CartLine, cartItemCount, cartSubtotalCents, fromCents } from "../cartTotals.service";
import {
    CustomerContext,
    DiscountTerms,
    Evaluation,
    PromotionRules,
    UsageCounts,
    evaluateDiscount,
    reasonMessage,
} from "./discountEngine";
import { normalizeCode } from "./codes";

// Database side of promotions: loads what the pure engine (discountEngine.ts) needs, and records
// usage (DiscountRedemptions). See PROMOTIONS-PLAN.md sections 4.2 and 4.3.

export type CodeWithPromotion = DiscountCode & { Promotion: Promotion | null };

// Orders that count as "completed" for first-order / customer-group rules. Cancelled orders do not
// count (refunded or never paid); Pending orders do not either (see PROMOTIONS-PLAN.md 3.1).
const COMPLETED = [OrderStatuses.Paid, OrderStatuses.Shipped, OrderStatuses.Delivered];
const ACTIVE_REDEMPTION = ["reserved", "consumed"];

// ── Loading ──────────────────────────────────────────────────────────────────

export async function findCode(code: string, transaction?: Transaction): Promise<CodeWithPromotion | null> {
    return (await DiscountCode.findOne({
        where: { code: normalizeCode(code) },
        include: [{ model: Promotion, as: "Promotion" }],
        transaction,
    })) as CodeWithPromotion | null;
}

export async function findCodeById(id: number, transaction?: Transaction): Promise<CodeWithPromotion | null> {
    return (await DiscountCode.findByPk(id, {
        include: [{ model: Promotion, as: "Promotion" }],
        transaction,
    })) as CodeWithPromotion | null;
}

// Personal codes use their snapshot (terms promised when issued); shared codes the promotion's.
export function termsFor(promotion: Promotion, code: DiscountCode): DiscountTerms {
    const src = code.discountType ? code : promotion;
    return {
        type: src.discountType,
        percentBp: src.percentBp,
        amountOffCents: src.amountOffCents,
        maxDiscountCents: src.maxDiscountCents,
        minSubtotalCents: src.minSubtotalCents,
        minItems: src.minItems,
    };
}

export function rulesFor(p: Promotion): PromotionRules {
    return {
        codeKind: p.codeKind,
        publishedAt: p.publishedAt,
        isPaused: !!p.isPaused,
        archivedAt: p.archivedAt,
        startsAt: p.startsAt,
        endsAt: p.endsAt,
        firstOrderOnly: !!p.firstOrderOnly,
        audience: p.audience,
        audienceDays: p.audienceDays,
        audienceMinSpentCents: p.audienceMinSpentCents,
        totalLimit: p.totalLimit,
        perCustomerLimit: p.perCustomerLimit,
    };
}

export async function loadCustomerContext(userId: number, transaction?: Transaction): Promise<CustomerContext> {
    const user = await User.findByPk(userId, { attributes: ["id", "createdAt"], transaction });
    const [row] = await sequelize.query<{ n: number; lastAt: Date | null; spent: string | null }>(
        `SELECT COUNT(*) AS n, MAX(createdAt) AS lastAt, SUM(totalAmount) AS spent
           FROM Orders WHERE userId = :userId AND status IN (:completed)`,
        { replacements: { userId, completed: COMPLETED }, type: QueryTypes.SELECT, transaction },
    );
    return {
        userId,
        registeredAt: user ? new Date(user.createdAt) : new Date(),
        previousOrders: Number(row?.n ?? 0),
        lastCompletedOrderAt: row?.lastAt ? new Date(row.lastAt) : null,
        lifetimeSpentCents: Math.round(Number(row?.spent ?? 0) * 100),
    };
}

// ignoreOwnPending: the customer's own reservations (their unpaid Pending orders) are not counted.
// Used for what the customer SEES (cart, applying a code, My discounts): their next checkout
// supersedes those orders and releases the uses (see supersedePendingOrders in order.controller.ts),
// so the code really is available to them. Checkout itself counts everything, after superseding.
export async function usageCounts(
    promotionId: number,
    userId: number,
    transaction?: Transaction,
    { ignoreOwnPending = false }: { ignoreOwnPending?: boolean } = {},
): Promise<UsageCounts> {
    const own = ignoreOwnPending ? "(userId = :userId AND status = 'reserved')" : "FALSE";
    const [row] = await sequelize.query<{ total: number | null; byCustomer: number | null }>(
        `SELECT SUM(NOT ${own}) AS total, SUM(userId = :userId AND NOT ${own}) AS byCustomer
           FROM DiscountRedemptions WHERE promotionId = :promotionId AND status IN (:active)`,
        { replacements: { promotionId, userId, active: ACTIVE_REDEMPTION }, type: QueryTypes.SELECT, transaction },
    );
    return { total: Number(row?.total ?? 0), byCustomer: Number(row?.byCustomer ?? 0) };
}

// ── Evaluating ───────────────────────────────────────────────────────────────

export interface CodeEvaluation {
    code: CodeWithPromotion;
    promotion: Promotion | null;
    terms: DiscountTerms | null;
    evaluation: Evaluation;
}

export async function evaluateCode(
    code: CodeWithPromotion,
    userId: number,
    lines: CartLine[],
    options: { transaction?: Transaction; now?: Date; customer?: CustomerContext; ignoreOwnPending?: boolean } = {},
): Promise<CodeEvaluation> {
    const promotion = code.Promotion;
    if (!promotion) {
        // Only possible for a code created before promotions that the boot backfill has not linked yet
        return { code, promotion: null, terms: null, evaluation: { eligible: false, reason: "NOT_FOUND" } };
    }
    const terms = termsFor(promotion, code);
    const [customer, usage] = await Promise.all([
        options.customer ?? loadCustomerContext(userId, options.transaction),
        usageCounts(promotion.id, userId, options.transaction, { ignoreOwnPending: options.ignoreOwnPending }),
    ]);
    const evaluation = evaluateDiscount({
        terms,
        rules: rulesFor(promotion),
        code: { code: code.code, userId: code.userId, expirationDate: code.expirationDate ? new Date(code.expirationDate) : null },
        cart: { subtotalCents: cartSubtotalCents(lines), itemCount: cartItemCount(lines) },
        customer,
        usage,
        now: options.now ?? new Date(),
    });
    return { code, promotion, terms, evaluation };
}

// Shape of a cart's discount in API responses.
// `percentage` is kept for the pre-promotions frontend ("WELCOME-… — 10% off").
export function describeDiscount(e: CodeEvaluation) {
    const { code, promotion, terms, evaluation } = e;
    return {
        code: code.code,
        description: promotion?.description ?? null,
        type: terms?.type ?? null,
        percentage: terms?.type === "percent" && terms.percentBp !== null ? terms.percentBp / 100 : null,
        amountOff: terms?.type === "fixed" && terms.amountOffCents !== null ? fromCents(terms.amountOffCents) : null,
        minSubtotal: terms?.minSubtotalCents ? fromCents(terms.minSubtotalCents) : null,
        minItems: terms?.minItems ?? null,
        maxDiscount: terms?.maxDiscountCents ? fromCents(terms.maxDiscountCents) : null,
        applied: evaluation.eligible,
        savings: evaluation.eligible ? fromCents(evaluation.discountCents) : 0,
        reason: evaluation.eligible === false ? evaluation.reason : null,
        message: evaluation.eligible === false ? reasonMessage(code.code, evaluation.reason, evaluation.data) : null,
        ...(evaluation.eligible === false && evaluation.data?.missingCents !== undefined && { missing: fromCents(evaluation.data.missingCents) }),
        ...(evaluation.eligible === false && evaluation.data?.missingItems !== undefined && { missingItems: evaluation.data.missingItems }),
    };
}

// ── Recording usage ──────────────────────────────────────────────────────────

export class DiscountUnavailableError extends Error {
    constructor(public readonly evaluation: Exclude<Evaluation, { eligible: true }>, public readonly code: string) {
        super(reasonMessage(code, evaluation.reason, evaluation.data));
    }
}

// Step 1 of reserving, inside the order-creation transaction. MUST be the first statement of a
// READ COMMITTED transaction: the promotion row lock serialises every checkout of this promotion,
// and READ COMMITTED makes the usage count below see reservations committed by the checkout that
// held the lock before us (REPEATABLE READ could count from an older snapshot and over-use the limit).
// Returns the discount the code gives now; throws DiscountUnavailableError if it no longer applies.
export async function lockAndEvaluate(codeId: number, userId: number, lines: CartLine[], t: Transaction): Promise<CodeEvaluation & { evaluation: { eligible: true; discountCents: number } }> {
    const code = (await DiscountCode.findByPk(codeId, { transaction: t })) as CodeWithPromotion | null;
    if (!code?.promotionId) throw new DiscountUnavailableError({ eligible: false, reason: "NOT_FOUND" }, code?.code ?? "");
    code.Promotion = await Promotion.findByPk(code.promotionId, { transaction: t, lock: t.LOCK.UPDATE });

    const result = await evaluateCode(code, userId, lines, { transaction: t });
    if (result.evaluation.eligible === false) throw new DiscountUnavailableError(result.evaluation, code.code);
    return result as CodeEvaluation & { evaluation: { eligible: true; discountCents: number } };
}

// Step 2: record the use for the new order (same transaction, after lockAndEvaluate).
export async function recordReservation(e: CodeEvaluation, orderId: number, userId: number, discountCents: number, t: Transaction): Promise<void> {
    await DiscountRedemption.create(
        { promotionId: e.promotion!.id, discountCodeId: e.code.id, userId, orderId, status: "reserved", discountCents },
        { transaction: t },
    );
    await syncLegacyUsedFlag(e.code.id, t);
}

// Order paid: the use is final (also if the order is cancelled later, as before promotions).
export async function consumeRedemption(orderId: number, t: Transaction): Promise<void> {
    const r = await DiscountRedemption.findOne({ where: { orderId }, transaction: t, lock: t.LOCK.UPDATE });
    if (!r || r.status === "consumed") return;
    await r.update({ status: "consumed" }, { transaction: t });
    await syncLegacyUsedFlag(r.discountCodeId, t, orderId);
}

// Pending order cancelled (customer, failed/abandoned payment, superseded checkout, no stock):
// the customer gets the use back.
export async function releaseRedemption(orderId: number, t: Transaction): Promise<void> {
    const r = await DiscountRedemption.findOne({ where: { orderId }, transaction: t, lock: t.LOCK.UPDATE });
    if (!r || r.status !== "reserved") return;
    await r.update({ status: "released" }, { transaction: t });
    await syncLegacyUsedFlag(r.discountCodeId, t);
}

// Keeps DiscountCodes.used / orderId (legacy, read by the admin UI and analytics until Stage 6)
// consistent with the usage rows, for personal codes only (a shared code is never "used up" by one order).
async function syncLegacyUsedFlag(codeId: number, t: Transaction, consumedOrderId?: number): Promise<void> {
    const code = await DiscountCode.findByPk(codeId, { transaction: t });
    if (!code || code.userId === null) return;
    const active = await DiscountRedemption.findOne({
        where: { discountCodeId: codeId, status: { [Op.in]: ACTIVE_REDEMPTION } },
        order: [["status", "ASC"]], // "consumed" before "reserved"
        transaction: t,
    });
    const orderId = consumedOrderId ?? (active?.status === "consumed" ? active.orderId : null);
    await code.update({ used: !!active, orderId }, { transaction: t });
}
