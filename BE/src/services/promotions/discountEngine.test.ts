import { describe, expect, it } from "vitest";
import {
    CustomerContext,
    DiscountTerms,
    EvaluationInput,
    PromotionRules,
    decideApply,
    discountAmountCents,
    evaluateDiscount,
    isCartReason,
    percentTerms,
    reasonMessage,
} from "./discountEngine";
import { cartItemCount, cartSubtotalCents, computeCartTotals } from "../cartTotals.service";

// ── Builders ─────────────────────────────────────────────────────────────────

const NOW = new Date("2026-12-25T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const daysFromNow = (n: number) => new Date(NOW.getTime() + n * DAY);

const percent = (bp: number, extra: Partial<DiscountTerms> = {}): DiscountTerms => ({
    type: "percent",
    percentBp: bp,
    amountOffCents: null,
    maxDiscountCents: null,
    minSubtotalCents: null,
    minItems: null,
    ...extra,
});

const fixed = (cents: number, minSubtotalCents: number, extra: Partial<DiscountTerms> = {}): DiscountTerms => ({
    type: "fixed",
    percentBp: null,
    amountOffCents: cents,
    maxDiscountCents: null,
    minSubtotalCents,
    minItems: null,
    ...extra,
});

const rules = (extra: Partial<PromotionRules> = {}): PromotionRules => ({
    codeKind: "shared",
    publishedAt: daysFromNow(-10),
    isPaused: false,
    archivedAt: null,
    startsAt: null,
    endsAt: null,
    firstOrderOnly: false,
    audience: "all",
    audienceDays: null,
    audienceMinSpentCents: null,
    totalLimit: null,
    perCustomerLimit: 1,
    ...extra,
});

const customer = (extra: Partial<CustomerContext> = {}): CustomerContext => ({
    userId: 7,
    registeredAt: daysFromNow(-400),
    previousOrders: 3,
    lastCompletedOrderAt: daysFromNow(-20),
    lifetimeSpentCents: 50_000,
    ...extra,
});

function input(extra: Partial<EvaluationInput> = {}): EvaluationInput {
    return {
        terms: percent(1000),
        rules: rules(),
        code: { code: "XMAS20", userId: null, expirationDate: null },
        cart: { subtotalCents: 12_800, itemCount: 2 },
        customer: customer(),
        usage: { total: 0, byCustomer: 0 },
        now: NOW,
        ...extra,
    };
}

const reasonOf = (i: EvaluationInput) => {
    const r = evaluateDiscount(i);
    return r.eligible ? "ELIGIBLE" : r.reason;
};

// ── Money ────────────────────────────────────────────────────────────────────

describe("discountAmountCents", () => {
    it("percent: rounds half-up once per order", () => {
        expect(discountAmountCents(percent(1000), 12_800)).toBe(1280); // 10% of $128.00
        expect(discountAmountCents(percent(1000), 6975)).toBe(698); // 697.5 -> 698
        expect(discountAmountCents(percent(1000), 6974)).toBe(697); // 697.4 -> 697
        expect(discountAmountCents(percent(2000), 12_800)).toBe(2560); // 20% of $128.00 = $25.60
        expect(discountAmountCents(percent(1250), 999)).toBe(125); // 124.875 -> 125
    });

    it("percent: the cap limits the discount", () => {
        expect(discountAmountCents(percent(1500, { maxDiscountCents: 4000 }), 20_000)).toBe(3000); // under the cap
        expect(discountAmountCents(percent(1500, { maxDiscountCents: 4000 }), 100_000)).toBe(4000); // 150 -> capped at 40
    });

    it("fixed: the amount, but never more than the subtotal", () => {
        expect(discountAmountCents(fixed(2000, 10_000), 12_800)).toBe(2000);
        expect(discountAmountCents(fixed(2000, 0), 700)).toBe(700);
    });

    it("empty cart: no discount", () => {
        expect(discountAmountCents(percent(1000), 0)).toBe(0);
        expect(discountAmountCents(fixed(2000, 0), 0)).toBe(0);
    });

    it("percentTerms converts legacy percentages", () => {
        expect(percentTerms(10).percentBp).toBe(1000);
        expect(percentTerms("10.00").percentBp).toBe(1000);
        expect(percentTerms("12.5").percentBp).toBe(1250);
    });
});

// ── computeCartTotals: same results as before promotions ─────────────────────

// Verbatim copy of the implementation before Stage 2 (percentage only), used as the reference.
function legacyComputeCartTotals(lines: { price: number | string; quantity: number; isActive?: boolean }[], discountPercentage: number | string | null) {
    const toCents = (amount: number | string): number => Math.round(Number(amount) * 100);
    const subtotalCents = lines.filter((l) => l.isActive !== false).reduce((sum, l) => sum + toCents(l.price) * l.quantity, 0);
    const pct = discountPercentage === null ? null : Number(discountPercentage);
    const discountCents = pct ? Math.floor((subtotalCents * Math.round(pct * 100) + 5000) / 10000) : 0;
    return { subtotalCents, discountCents, totalCents: subtotalCents - discountCents, discountPercentage: pct || null };
}

describe("computeCartTotals", () => {
    it("matches the legacy implementation for 5,000 random carts", () => {
        let seed = 42;
        const rand = () => ((seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31) / 2 ** 31);
        for (let i = 0; i < 5000; i++) {
            const lines = Array.from({ length: 1 + Math.floor(rand() * 5) }, () => ({
                price: (Math.floor(rand() * 100_000) / 100).toFixed(2), // DECIMAL strings as mysql2 returns them
                quantity: 1 + Math.floor(rand() * 5),
                isActive: rand() > 0.15,
            }));
            const pct = rand() > 0.3 ? [5, 10, 12.5, 15, 20, 33.33, "10.00"][Math.floor(rand() * 7)] : null;
            const expected = legacyComputeCartTotals(lines, pct);
            const actual = computeCartTotals(lines, pct === null ? null : percentTerms(pct));
            expect(actual).toEqual(expected);
        }
    });

    it("fixed-amount terms", () => {
        const t = computeCartTotals([{ price: "64.00", quantity: 2 }], fixed(2000, 10_000));
        expect(t).toEqual({ subtotalCents: 12_800, discountCents: 2000, totalCents: 10_800, discountPercentage: null });
    });

    it("inactive lines are excluded from subtotal and item count", () => {
        const lines = [
            { price: "10.00", quantity: 2 },
            { price: "99.00", quantity: 5, isActive: false },
        ];
        expect(cartSubtotalCents(lines)).toBe(2000);
        expect(cartItemCount(lines)).toBe(2);
    });
});

// ── Eligibility ──────────────────────────────────────────────────────────────

describe("evaluateDiscount", () => {
    it("eligible: returns the discount", () => {
        expect(evaluateDiscount(input())).toEqual({ eligible: true, discountCents: 1280 });
    });

    describe("code ownership and visibility", () => {
        it("someone else's personal code looks unknown", () => {
            expect(reasonOf(input({ rules: rules({ codeKind: "personal" }), code: { code: "WELCOME-1", userId: 99, expirationDate: null } }))).toBe("NOT_FOUND");
        });
        it("own personal code works", () => {
            expect(reasonOf(input({ rules: rules({ codeKind: "personal" }), code: { code: "WELCOME-1", userId: 7, expirationDate: null } }))).toBe("ELIGIBLE");
        });
        it("a personal promotion's code without an owner is invalid", () => {
            expect(reasonOf(input({ rules: rules({ codeKind: "personal" }) }))).toBe("NOT_FOUND");
        });
        it("draft promotion looks unknown", () => {
            expect(reasonOf(input({ rules: rules({ publishedAt: null }) }))).toBe("NOT_FOUND");
        });
    });

    describe("validity window", () => {
        it("not started yet", () => {
            const r = evaluateDiscount(input({ rules: rules({ startsAt: daysFromNow(2) }) }));
            expect(r).toEqual({ eligible: false, reason: "NOT_STARTED", data: { startsAt: daysFromNow(2) } });
        });
        it("starts exactly now: valid", () => {
            expect(reasonOf(input({ rules: rules({ startsAt: NOW }) }))).toBe("ELIGIBLE");
        });
        it("ends exactly now: expired (end is exclusive)", () => {
            expect(reasonOf(input({ rules: rules({ endsAt: NOW }) }))).toBe("EXPIRED");
        });
        it("one millisecond before the end: valid", () => {
            expect(reasonOf(input({ rules: rules({ endsAt: new Date(NOW.getTime() + 1) }) }))).toBe("ELIGIBLE");
        });
        it("personal code expired (issue + validity days)", () => {
            const code = { code: "WELCOME-1", userId: 7, expirationDate: daysFromNow(-1) };
            expect(reasonOf(input({ rules: rules({ codeKind: "personal" }), code }))).toBe("EXPIRED");
        });
        it("archived promotion: expired", () => {
            expect(reasonOf(input({ rules: rules({ archivedAt: daysFromNow(-1) }) }))).toBe("EXPIRED");
        });
        it("paused", () => {
            expect(reasonOf(input({ rules: rules({ isPaused: true }) }))).toBe("PAUSED");
        });
    });

    describe("usage limits", () => {
        it("per customer (default 1)", () => {
            expect(reasonOf(input({ usage: { total: 5, byCustomer: 1 } }))).toBe("ALREADY_USED");
        });
        it("per customer limit 3: third use allowed, fourth not", () => {
            const r = rules({ perCustomerLimit: 3 });
            expect(reasonOf(input({ rules: r, usage: { total: 2, byCustomer: 2 } }))).toBe("ELIGIBLE");
            expect(reasonOf(input({ rules: r, usage: { total: 3, byCustomer: 3 } }))).toBe("ALREADY_USED");
        });
        it("total limit", () => {
            const r = rules({ totalLimit: 100 });
            expect(reasonOf(input({ rules: r, usage: { total: 99, byCustomer: 0 } }))).toBe("ELIGIBLE");
            expect(reasonOf(input({ rules: r, usage: { total: 100, byCustomer: 0 } }))).toBe("EXHAUSTED");
        });
    });

    describe("first order only (C2)", () => {
        it("customer with previous orders", () => {
            expect(reasonOf(input({ rules: rules({ firstOrderOnly: true }) }))).toBe("FIRST_ORDER_ONLY");
        });
        it("customer without orders", () => {
            expect(reasonOf(input({ rules: rules({ firstOrderOnly: true }), customer: customer({ previousOrders: 0 }) }))).toBe("ELIGIBLE");
        });
    });

    describe("customer groups (C5)", () => {
        it("new: registered within N days", () => {
            const r = rules({ audience: "new", audienceDays: 30 });
            expect(reasonOf(input({ rules: r, customer: customer({ registeredAt: daysFromNow(-29) }) }))).toBe("ELIGIBLE");
            expect(reasonOf(input({ rules: r, customer: customer({ registeredAt: daysFromNow(-30) }) }))).toBe("ELIGIBLE"); // boundary inclusive
            expect(reasonOf(input({ rules: r, customer: customer({ registeredAt: daysFromNow(-31) }) }))).toBe("NOT_IN_AUDIENCE");
        });
        it("inactive: ordered before, but not in the last N days", () => {
            const r = rules({ audience: "inactive", audienceDays: 90 });
            expect(reasonOf(input({ rules: r, customer: customer({ lastCompletedOrderAt: daysFromNow(-91) }) }))).toBe("ELIGIBLE");
            expect(reasonOf(input({ rules: r, customer: customer({ lastCompletedOrderAt: daysFromNow(-90) }) }))).toBe("NOT_IN_AUDIENCE");
            expect(reasonOf(input({ rules: r, customer: customer({ lastCompletedOrderAt: daysFromNow(-5) }) }))).toBe("NOT_IN_AUDIENCE");
        });
        it("inactive: a customer who never ordered does not count", () => {
            const r = rules({ audience: "inactive", audienceDays: 90 });
            expect(reasonOf(input({ rules: r, customer: customer({ previousOrders: 0, lastCompletedOrderAt: null }) }))).toBe("NOT_IN_AUDIENCE");
        });
        it("top spenders: lifetime spend >= X", () => {
            const r = rules({ audience: "top_spenders", audienceMinSpentCents: 50_000 });
            expect(reasonOf(input({ rules: r, customer: customer({ lifetimeSpentCents: 50_000 }) }))).toBe("ELIGIBLE");
            expect(reasonOf(input({ rules: r, customer: customer({ lifetimeSpentCents: 49_999 }) }))).toBe("NOT_IN_AUDIENCE");
        });
        it("misconfigured group (no days / no amount) fails closed", () => {
            expect(reasonOf(input({ rules: rules({ audience: "new", audienceDays: null }) }))).toBe("NOT_IN_AUDIENCE");
            expect(reasonOf(input({ rules: rules({ audience: "top_spenders", audienceMinSpentCents: null }) }))).toBe("NOT_IN_AUDIENCE");
        });
    });

    describe("cart conditions (C1, C4)", () => {
        it("minimum subtotal: reports how much is missing", () => {
            const r = evaluateDiscount(input({ terms: fixed(2000, 10_000), cart: { subtotalCents: 8760, itemCount: 2 } }));
            expect(r).toEqual({ eligible: false, reason: "MIN_SUBTOTAL", data: { missingCents: 1240, minSubtotalCents: 10_000 } });
        });
        it("minimum subtotal reached exactly: applies", () => {
            expect(evaluateDiscount(input({ terms: fixed(2000, 10_000), cart: { subtotalCents: 10_000, itemCount: 1 } }))).toEqual({
                eligible: true,
                discountCents: 2000,
            });
        });
        it("minimum items: reports how many are missing", () => {
            const r = evaluateDiscount(input({ terms: percent(1000, { minItems: 3 }), cart: { subtotalCents: 5000, itemCount: 2 } }));
            expect(r).toEqual({ eligible: false, reason: "MIN_ITEMS", data: { missingItems: 1, minItems: 3 } });
        });
        it("minimum items reached: applies", () => {
            expect(reasonOf(input({ terms: percent(1000, { minItems: 3 }), cart: { subtotalCents: 5000, itemCount: 3 } }))).toBe("ELIGIBLE");
        });
    });

    describe("order of checks", () => {
        it("account problems are reported before cart problems", () => {
            const i = input({ terms: fixed(2000, 10_000), cart: { subtotalCents: 100, itemCount: 1 }, usage: { total: 1, byCustomer: 1 } });
            expect(reasonOf(i)).toBe("ALREADY_USED");
        });
        it("expiry is reported before pause", () => {
            expect(reasonOf(input({ rules: rules({ isPaused: true, endsAt: daysFromNow(-1) }) }))).toBe("EXPIRED");
        });
    });

    it("only cart reasons can be fixed by the customer", () => {
        expect(isCartReason("MIN_SUBTOTAL")).toBe(true);
        expect(isCartReason("MIN_ITEMS")).toBe(true);
        expect(isCartReason("EXPIRED")).toBe(false);
        expect(isCartReason("ALREADY_USED")).toBe(false);
    });
});

// ── One code per order ───────────────────────────────────────────────────────

describe("decideApply (higher saving wins)", () => {
    const yes = (discountCents: number) => ({ eligible: true as const, discountCents });
    const noCart = { eligible: false as const, reason: "MIN_SUBTOTAL" as const, data: { missingCents: 500 } };
    const noHard = { eligible: false as const, reason: "EXPIRED" as const };

    it("no current code: the new one is applied", () => {
        expect(decideApply(null, yes(1000))).toBe("replace");
    });
    it("the new code saves more: replace", () => {
        expect(decideApply(yes(1280), yes(2000))).toBe("replace");
    });
    it("the current code saves more: keep", () => {
        expect(decideApply(yes(2000), yes(1280))).toBe("keep");
    });
    it("tie: keep the current code", () => {
        expect(decideApply(yes(2000), yes(2000))).toBe("keep");
    });
    it("percent vs fixed, compared in dollars on the actual cart", () => {
        // $120 cart: 10% = $12, $20 off ($100+) = $20 -> fixed wins
        const cart = { subtotalCents: 12_000, itemCount: 2 };
        const pct = evaluateDiscount(input({ terms: percent(1000), cart }));
        const fix = evaluateDiscount(input({ terms: fixed(2000, 10_000), cart }));
        expect(decideApply(pct, fix)).toBe("replace");
        // $300 cart: 10% = $30 beats $20 -> keep
        const big = { subtotalCents: 30_000, itemCount: 2 };
        expect(decideApply(evaluateDiscount(input({ terms: percent(1000), cart: big })), evaluateDiscount(input({ terms: fixed(2000, 10_000), cart: big })))).toBe("keep");
    });
    it("a code that cannot be used at all is rejected", () => {
        expect(decideApply(null, noHard)).toBe("reject");
        expect(decideApply(yes(1000), noHard)).toBe("reject");
    });
    it("a code that only misses a cart condition is attached when nothing applies yet", () => {
        expect(decideApply(null, noCart)).toBe("replace");
        expect(decideApply(noCart, noCart)).toBe("replace"); // latest choice
    });
    it("a working code is not replaced by one that does not apply yet", () => {
        expect(decideApply(yes(500), noCart)).toBe("keep");
    });
});

// ── Messages ─────────────────────────────────────────────────────────────────

describe("reasonMessage", () => {
    it("minimum subtotal", () => {
        expect(reasonMessage("XMAS20", "MIN_SUBTOTAL", { missingCents: 1240, minSubtotalCents: 10_000 })).toBe(
            "Add $12.40 more to use XMAS20 (minimum order $100.00).",
        );
    });
    it("minimum items (singular / plural)", () => {
        expect(reasonMessage("BUNDLE10", "MIN_ITEMS", { missingItems: 1, minItems: 3 })).toBe("Add 1 more item to use BUNDLE10 (minimum 3 items).");
        expect(reasonMessage("BUNDLE10", "MIN_ITEMS", { missingItems: 2, minItems: 3 })).toBe("Add 2 more items to use BUNDLE10 (minimum 3 items).");
    });
    it("dates", () => {
        expect(reasonMessage("XMAS20", "EXPIRED", { endedAt: new Date("2026-12-24T10:00:00Z") })).toBe("XMAS20 expired on Dec 24, 2026.");
        expect(reasonMessage("SPRING15", "NOT_STARTED", { startsAt: new Date("2027-03-01T00:00:00Z") })).toBe("SPRING15 is valid from Mar 1, 2027.");
    });
    it("unknown code does not reveal anything", () => {
        expect(reasonMessage("WELCOME-1", "NOT_FOUND")).toBe("Invalid discount code.");
    });
    it("every reason has a message", () => {
        const reasons = ["NOT_FOUND", "NOT_STARTED", "EXPIRED", "PAUSED", "EXHAUSTED", "ALREADY_USED", "FIRST_ORDER_ONLY", "NOT_IN_AUDIENCE", "MIN_SUBTOTAL", "MIN_ITEMS"] as const;
        for (const r of reasons) expect(reasonMessage("CODE", r).length).toBeGreaterThan(5);
    });
});
