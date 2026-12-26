// Discount engine: decides whether a code applies to a cart and how much it saves.
// Pure functions only (no database), so every rule is unit-tested (discountEngine.test.ts).
// The same functions are used for the cart page, applying a code and the Stripe charge,
// so the total the customer sees is the total they pay. See PROMOTIONS-PLAN.md (AD6).
//
// All money is in integer cents; percentages are basis points (1000 = 10%).

import type { DiscountType, PromotionAudience, PromotionCodeKind } from "../../models/promotion.model";

// ── Inputs ───────────────────────────────────────────────────────────────────

// The money terms: from a personal code's snapshot, or from the promotion for shared codes.
export interface DiscountTerms {
    type: DiscountType;
    percentBp: number | null;
    amountOffCents: number | null;
    maxDiscountCents: number | null;
    minSubtotalCents: number | null;
    minItems: number | null;
}

// Rules that always come from the promotion (live), see promotion.model.ts.
export interface PromotionRules {
    codeKind: PromotionCodeKind;
    publishedAt: Date | null;
    isPaused: boolean;
    archivedAt: Date | null;
    startsAt: Date | null;
    endsAt: Date | null;
    firstOrderOnly: boolean;
    audience: PromotionAudience;
    audienceDays: number | null;
    audienceMinSpentCents: number | null;
    totalLimit: number | null;
    perCustomerLimit: number;
}

export interface CodeInfo {
    code: string;
    userId: number | null; // personal codes belong to one customer
    expirationDate: Date | null;
}

export interface CartSummary {
    subtotalCents: number; // active lines only
    itemCount: number; // units (sum of quantities) of active lines
}

export interface CustomerContext {
    userId: number;
    registeredAt: Date;
    previousOrders: number; // orders that count for "first order only" (decided by the caller)
    lastCompletedOrderAt: Date | null;
    lifetimeSpentCents: number;
}

// Uses that already count against the limits (reserved + consumed), excluding the order being evaluated.
export interface UsageCounts {
    total: number;
    byCustomer: number;
}

export interface EvaluationInput {
    terms: DiscountTerms;
    rules: PromotionRules;
    code: CodeInfo;
    cart: CartSummary;
    customer: CustomerContext;
    usage: UsageCounts;
    now: Date;
}

// ── Result ───────────────────────────────────────────────────────────────────

export type IneligibleReason =
    | "NOT_FOUND" // unknown code, someone else's personal code, or a draft promotion
    | "NOT_STARTED"
    | "EXPIRED"
    | "PAUSED"
    | "EXHAUSTED" // total limit reached
    | "ALREADY_USED" // per-customer limit reached
    | "FIRST_ORDER_ONLY"
    | "NOT_IN_AUDIENCE"
    | "MIN_SUBTOTAL"
    | "MIN_ITEMS";

export interface IneligibleData {
    missingCents?: number; // MIN_SUBTOTAL
    minSubtotalCents?: number;
    missingItems?: number; // MIN_ITEMS
    minItems?: number;
    startsAt?: Date; // NOT_STARTED
    endedAt?: Date; // EXPIRED
}

export type Evaluation =
    | { eligible: true; discountCents: number }
    | { eligible: false; reason: IneligibleReason; data?: IneligibleData };

// Reasons the customer can fix by changing the cart. A code that fails only for one of these can
// stay attached to the cart ("Add $12.40 more to use XMAS20") and applies once the cart qualifies.
const CART_REASONS: ReadonlySet<IneligibleReason> = new Set(["MIN_SUBTOTAL", "MIN_ITEMS"]);
export const isCartReason = (reason: IneligibleReason): boolean => CART_REASONS.has(reason);

const DAY_MS = 24 * 60 * 60 * 1000;

// ── Money ────────────────────────────────────────────────────────────────────

// The discount for a subtotal, ignoring eligibility. Never more than the subtotal.
export function discountAmountCents(terms: DiscountTerms, subtotalCents: number): number {
    if (subtotalCents <= 0) return 0;
    let cents: number;
    if (terms.type === "percent") {
        // Rounded once per order, half-up, integer math only (same formula as before promotions):
        // cents * bp / 10000, + 5000 to round half-up.
        cents = Math.floor((subtotalCents * (terms.percentBp ?? 0) + 5000) / 10000);
        if (terms.maxDiscountCents !== null) cents = Math.min(cents, terms.maxDiscountCents);
    } else {
        cents = terms.amountOffCents ?? 0;
    }
    return Math.max(0, Math.min(cents, subtotalCents));
}

// Legacy: a plain percentage (e.g. 10 or "10.00") as terms.
export function percentTerms(percentage: number | string): DiscountTerms {
    return {
        type: "percent",
        percentBp: Math.round(Number(percentage) * 100),
        amountOffCents: null,
        maxDiscountCents: null,
        minSubtotalCents: null,
        minItems: null,
    };
}

// ── Eligibility ──────────────────────────────────────────────────────────────

// Checks run in this order so the customer sees the most relevant reason: is the code usable at
// all, then may this customer use it, and last what the cart is missing (fixable by the customer).
export function evaluateDiscount(input: EvaluationInput): Evaluation {
    const { terms, rules, code, cart, customer, usage, now } = input;
    const t = now.getTime();

    // Someone else's personal code is reported as unknown, so codes cannot be probed.
    if (code.userId !== null && code.userId !== customer.userId) return no("NOT_FOUND");
    if (rules.codeKind === "personal" && code.userId === null) return no("NOT_FOUND");
    if (!rules.publishedAt) return no("NOT_FOUND"); // draft

    if (rules.archivedAt) return no("EXPIRED", { endedAt: rules.archivedAt });
    if (rules.endsAt && t >= rules.endsAt.getTime()) return no("EXPIRED", { endedAt: rules.endsAt });
    if (code.expirationDate && t >= code.expirationDate.getTime()) return no("EXPIRED", { endedAt: code.expirationDate });
    if (rules.startsAt && t < rules.startsAt.getTime()) return no("NOT_STARTED", { startsAt: rules.startsAt });
    if (rules.isPaused) return no("PAUSED");

    if (usage.byCustomer >= rules.perCustomerLimit) return no("ALREADY_USED");
    if (rules.totalLimit !== null && usage.total >= rules.totalLimit) return no("EXHAUSTED");

    if (rules.firstOrderOnly && customer.previousOrders > 0) return no("FIRST_ORDER_ONLY");
    if (!inAudience(rules, customer, t)) return no("NOT_IN_AUDIENCE");

    if (terms.minSubtotalCents !== null && cart.subtotalCents < terms.minSubtotalCents) {
        return no("MIN_SUBTOTAL", {
            missingCents: terms.minSubtotalCents - cart.subtotalCents,
            minSubtotalCents: terms.minSubtotalCents,
        });
    }
    if (terms.minItems !== null && cart.itemCount < terms.minItems) {
        return no("MIN_ITEMS", { missingItems: terms.minItems - cart.itemCount, minItems: terms.minItems });
    }

    return { eligible: true, discountCents: discountAmountCents(terms, cart.subtotalCents) };
}

function inAudience(rules: PromotionRules, customer: CustomerContext, t: number): boolean {
    switch (rules.audience) {
        case "all":
            return true;
        case "new":
            // registered within the last N days
            return rules.audienceDays !== null && t - customer.registeredAt.getTime() <= rules.audienceDays * DAY_MS;
        case "inactive":
            // ordered before, but not in the last N days (never ordered = not "inactive")
            return (
                rules.audienceDays !== null &&
                customer.lastCompletedOrderAt !== null &&
                t - customer.lastCompletedOrderAt.getTime() > rules.audienceDays * DAY_MS
            );
        case "top_spenders":
            return rules.audienceMinSpentCents !== null && customer.lifetimeSpentCents >= rules.audienceMinSpentCents;
        default:
            return false; // unknown audience value: fail closed
    }
}

const no = (reason: IneligibleReason, data?: IneligibleData): Evaluation => ({ eligible: false, reason, data });

// ── One code per order: which one to keep ────────────────────────────────────

export type ApplyDecision =
    | "replace" // the new code becomes the cart's code
    | "keep" // the current code stays (it saves at least as much)
    | "reject"; // the new code cannot be used at all (the current one, if any, stays)

// The code with the higher saving on the current cart wins (ties keep the current code).
// A code that only misses a cart condition (minimum subtotal/items) can be attached; it then wins
// over a current code that does not apply either, because it is the customer's latest choice.
export function decideApply(current: Evaluation | null, candidate: Evaluation): ApplyDecision {
    if (candidate.eligible === false && !isCartReason(candidate.reason)) return "reject";
    if (current === null || !current.eligible) return "replace";
    if (!candidate.eligible) return "keep";
    return candidate.discountCents > current.discountCents ? "replace" : "keep";
}

// ── Customer-facing messages ─────────────────────────────────────────────────

export const formatUsd = (cents: number): string => `$${(cents / 100).toFixed(2)}`;

const formatDate = (d: Date): string =>
    d.toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

export function reasonMessage(code: string, reason: IneligibleReason, data: IneligibleData = {}): string {
    switch (reason) {
        case "NOT_FOUND":
            return "Invalid discount code.";
        case "NOT_STARTED":
            return data.startsAt ? `${code} is valid from ${formatDate(data.startsAt)}.` : `${code} is not active yet.`;
        case "EXPIRED":
            return data.endedAt ? `${code} expired on ${formatDate(data.endedAt)}.` : `${code} has expired.`;
        case "PAUSED":
            return `${code} is currently not available.`;
        case "EXHAUSTED":
            return `${code} has reached its usage limit.`;
        case "ALREADY_USED":
            return `You have already used ${code}.`;
        case "FIRST_ORDER_ONLY":
            return `${code} is valid on your first order only.`;
        case "NOT_IN_AUDIENCE":
            return `${code} is not available for your account.`;
        case "MIN_SUBTOTAL":
            return `Add ${formatUsd(data.missingCents ?? 0)} more to use ${code} (minimum order ${formatUsd(data.minSubtotalCents ?? 0)}).`;
        case "MIN_ITEMS": {
            const n = data.missingItems ?? 0;
            return `Add ${n} more item${n === 1 ? "" : "s"} to use ${code} (minimum ${data.minItems} items).`;
        }
    }
}
