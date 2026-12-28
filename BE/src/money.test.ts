import type { AddressInfo } from "node:net";
import http from "node:http";
import jwt from "jsonwebtoken";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Payments and background jobs (plan Step 5): the real app and services, with models and Stripe stubbed.
const state = vi.hoisted(() => {
    Object.assign(process.env, {
        DB_HOST: "127.0.0.1",
        DB_PORT: "1",
        DB_NAME: "test",
        DB_USER: "test",
        DB_PASSWORD: "test",
        DB_SYNC: "false",
        JWT_SECRET: "test-only",
        STRIPE_SECRET_KEY: "sk_test_unit",
        STRIPE_WEBHOOK_SECRET: "whsec_unit",
        BREVO_API_KEY: "test-only",
        BREVO_SENDER_EMAIL: "shop@example.com",
        ADMIN_ALERT_EMAIL: "",
        SENTRY_DSN: "",
    });
    /* eslint-disable @typescript-eslint/no-explicit-any */
    return { lines: [] as any[], alerts: [] as any[], commitFails: false, beginFails: false, begun: 0 };
    /* eslint-enable @typescript-eslint/no-explicit-any */
});

vi.mock("./lib/logger", async (original) => {
    const actual = await original<typeof import("./lib/logger")>();
    return {
        ...actual,
        logger: actual.createLogger({
            destination: { write: (line: string) => void state.lines.push(JSON.parse(line)) },
            report: (level, fields, message, err) => void state.alerts.push({ level, fields, message, err }),
        }),
    };
});
vi.mock("./config/database", async (original) => {
    const actual = await original<typeof import("./config/database")>();
    actual.default.authenticate = async () => undefined;
    actual.default.query = (async () => [{ acquired: 1 }]) as never;
    // Like Sequelize: afterCommit hooks run even when COMMIT fails.
    actual.default.transaction = (async (first?: unknown, second?: unknown) => {
        state.begun++;
        if (state.beginFails) throw new Error("ETIMEDOUT");
        const work = (typeof first === "function" ? first : second) as ((t: unknown) => Promise<unknown>) | undefined;
        const hooks: (() => void)[] = [];
        const t = { LOCK: { UPDATE: "UPDATE" }, afterCommit: (hook: () => void) => hooks.push(hook), commit: async () => undefined };
        if (!work) return t;
        const result = await work(t);
        hooks.forEach((hook) => hook());
        if (state.commitFails) throw new Error("commit failed");
        return result;
    }) as never;
    return actual;
});
vi.mock("./services/promotions/bootstrap", async (original) => ({ ...(await original<object>()), initPromotions: async () => undefined }));
vi.mock("./services/promotions/promotion.service", async (original) => ({
    ...(await original<object>()),
    releaseRedemption: async () => undefined,
    consumeRedemption: async () => undefined,
}));

import app from "./app";
import stripe from "./config/stripe";
import { OrderStatuses as Status } from "./enums/order-enums.enum";
import { reconcileStaleOrders } from "./jobs/staleOrderReconciliation";
import { Address } from "./models/address.model";
import { Cart } from "./models/cart.model";
import { CartProduct } from "./models/cartProduct.model";
import { Order } from "./models/order.model";
import { OrderProduct } from "./models/orderProduct.model";
import { OrderStatusHistory } from "./models/orderStatusHistory.model";
import { Outbox } from "./models/outbox.model";
import { Product } from "./models/product.model";
import { ProductVariant } from "./models/productVariant.model";
import { User } from "./models/user.model";
import { fulfilOrder, transitionOrder } from "./services/orders.service";
import { kickOutbox, processOutboxBatch } from "./services/outbox.service";
import { runWithLogContext } from "./lib/logContext";

let server: http.Server;
let base: string;
beforeAll(async () => {
    // startOutboxWorker polls: give it an empty queue
    vi.spyOn(Outbox, "findAll").mockResolvedValue([]);
    await new Promise<void>((resolve) => (server = app.listen(0, () => resolve())));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => void server.close());

const PI = "pi_test_1";
let order: { id: number; userId: number; status: Status; stripePaymentIntentId: string; update: (values: object) => Promise<void> } | null;
let refundQueued: boolean;
let stock: number;
// One variant (id 11) of product 1, as both the stock service and loadVariantDetails read it
const mugVariant = () => ({
    id: 11,
    productId: 1,
    stock,
    finalPrice: "10.00",
    sku: null,
    supplyPrice: null,
    margin: null,
    imageUrl: null,
    isActive: true,
    archivedAt: null,
    variantValues: [],
    Product: { name: "Mug", imageUrl: "mug.jpg", supplyPrice: "5.00", margin: "100.00", isActive: true, starReview: null, ProductCategory: { categoryName: "Home", isActive: true } },
});

beforeEach(async () => {
    await new Promise((resolve) => setTimeout(resolve, 5)); // let a kicked outbox finish
    state.lines.length = 0;
    state.alerts.length = 0;
    Object.assign(state, { commitFails: false, beginFails: false, begun: 0 });
    refundQueued = false;
    stock = 5;
    order = { id: 7, userId: 13, status: Status.Pending, stripePaymentIntentId: PI, update: async (values) => void Object.assign(order!, values) };

    vi.spyOn(Order, "findOne").mockImplementation((async (options: { where: { status?: Status } }) =>
        order && (options.where.status === undefined || options.where.status === order.status) ? order : null) as never);
    vi.spyOn(Order, "findByPk").mockImplementation((async () => order) as never);
    vi.spyOn(Order, "findAll").mockImplementation((async () => (order ? [order] : [])) as never);
    vi.spyOn(OrderStatusHistory, "create").mockResolvedValue({} as never);
    vi.spyOn(OrderProduct, "findAll").mockResolvedValue([{ productId: 1, variantId: 11, quantity: 2 }] as never);
    // Stock is per variant (services/catalog/stock.ts); products are only locked and deactivated
    vi.spyOn(Product, "findAll").mockResolvedValue([{ id: 1 }] as never);
    vi.spyOn(Product, "update").mockResolvedValue([1] as never);
    vi.spyOn(ProductVariant, "findAll").mockImplementation((async () => [mugVariant()]) as never);
    vi.spyOn(ProductVariant, "increment").mockResolvedValue([] as never);
    vi.spyOn(ProductVariant, "decrement").mockResolvedValue([] as never);
    vi.spyOn(Cart, "findOne").mockResolvedValue(null);
    vi.spyOn(Outbox, "findOrCreate").mockResolvedValue([{}, true] as never);
    vi.spyOn(Outbox, "create").mockResolvedValue({} as never);
    vi.spyOn(Outbox, "findOne").mockImplementation((async () => (refundQueued ? { id: 1 } : null)) as never);
    vi.spyOn(Outbox, "findAll").mockResolvedValue([]);
    vi.spyOn(Outbox, "update").mockResolvedValue([1] as never);
});
afterEach(() => vi.restoreAllMocks());

async function webhook(type: string, id = "evt_1") {
    const payload = JSON.stringify({ id, object: "event", type, data: { object: { id: PI, object: "payment_intent" } } });
    const signature = stripe.webhooks.generateTestHeaderString({ payload, secret: "whsec_unit" });
    return fetch(`${base}/webhook`, { method: "POST", body: payload, headers: { "content-type": "application/json", "stripe-signature": signature } });
}
const logged = (event: string) => state.lines.filter((line) => line.event === event);
const alerted = () => state.alerts.map((alert) => alert.fields.event);

describe("T1: a payment nobody can fulfil", () => {
    it("alerts when there is no order", async () => {
        order = null;
        expect((await webhook("payment_intent.succeeded")).status).toBe(200);
        expect(logged("payment.without_fulfillable_order")[0]).toMatchObject({ level: "error", paymentIntentId: PI, stripeEventId: "evt_1", reason: "no_order" });
        expect(alerted()).toEqual(["payment.without_fulfillable_order"]);
    });

    it("alerts when the order was cancelled and no refund is queued", async () => {
        order!.status = Status.Cancelled;
        await webhook("payment_intent.succeeded");
        expect(logged("payment.without_fulfillable_order")[0]).toMatchObject({ orderId: 7, orderStatus: "Cancelled", reason: "cancelled_without_refund" });
        expect(alerted()).toHaveLength(1);
    });

    it("does not alert for a redelivery of an order that was cancelled and refunded", async () => {
        order!.status = Status.Cancelled;
        refundQueued = true;
        await webhook("payment_intent.succeeded");
        expect(logged("payment.duplicate_delivery")[0]).toMatchObject({ level: "info", orderId: 7, orderStatus: "Cancelled" });
        expect(alerted()).toEqual([]);
    });

    it.each([Status.Paid, Status.Shipped, Status.Delivered])("does not alert for a redelivery at status %s", async (status) => {
        order!.status = status;
        await webhook("payment_intent.succeeded");
        expect(logged("payment.duplicate_delivery")).toHaveLength(1);
        expect(alerted()).toEqual([]);
    });
});

describe("T2: success is only logged once it is committed", () => {
    it("fulfilled", async () => {
        await webhook("payment_intent.succeeded");
        expect(vi.mocked(ProductVariant.decrement).mock.calls.map((c) => [c[1].by, (c[1].where as { id: number }).id])).toEqual([[2, 11]]);
        expect(logged("payment.fulfilled")[0]).toMatchObject({ level: "info", orderId: 7, paymentIntentId: PI, source: "webhook" });
        expect(logged("order.status_changed")[0]).toMatchObject({ from: "Pending", to: "Paid", actorType: "system", paymentIntentId: PI });
        expect(alerted()).toEqual([]);
    });

    it("not fulfilled when COMMIT fails", async () => {
        state.commitFails = true;
        await expect(fulfilOrder(PI, "webhook")).rejects.toThrow("commit failed");
        expect([...logged("payment.fulfilled"), ...logged("order.status_changed")]).toEqual([]);
    });

    it("no refund when COMMIT fails", async () => {
        state.commitFails = true;
        stock = 0;
        await expect(fulfilOrder(PI, "webhook")).rejects.toThrow("commit failed");
        expect([...logged("payment.refund_queued"), ...logged("order.status_changed")]).toEqual([]);
    });

    it("no status change when COMMIT fails", async () => {
        state.commitFails = true;
        await expect(transitionOrder(7, Status.Cancelled, { type: "customer", id: 13 })).rejects.toThrow("commit failed");
        expect(logged("order.status_changed")).toEqual([]);
    });

    it("no checkout when COMMIT fails", async () => {
        stubCheckout();
        state.commitFails = true;
        expect((await checkout()).status).toBe(500);
        expect(logged("checkout.intent_created")).toEqual([]);
    });

    it("a refund for missing stock is a warning", async () => {
        stock = 0;
        await webhook("payment_intent.succeeded");
        expect(logged("payment.refund_queued")[0]).toMatchObject({ level: "warn", orderId: 7, paymentIntentId: PI, reason: "insufficient_stock" });
        expect(logged("payment.fulfilled")).toEqual([]);
    });

    it("so is a refund for an admin's cancellation", async () => {
        order!.status = Status.Paid;
        await transitionOrder(7, Status.Cancelled, { type: "admin", id: 1 }, { reason: "changed_by_admin" });
        // the stock of the paid order goes back to its variant
        expect(vi.mocked(ProductVariant.increment).mock.calls.map((c) => [c[1].by, (c[1].where as { id: number }).id])).toEqual([[2, 11]]);
        expect(logged("payment.refund_queued")[0]).toMatchObject({ orderId: 7, reason: "changed_by_admin" });
    });
});

describe("T8: a failed webhook says which payment", () => {
    it("fulfilment", async () => {
        state.commitFails = true;
        expect((await webhook("payment_intent.succeeded")).status).toBe(200); // unchanged, B6
        const [line] = logged("payment.fulfil_failed");
        expect(line).toMatchObject({ level: "error", paymentIntentId: PI, stripeEventId: "evt_1", err: { message: "commit failed" } });
        expect(line.requestId).toBeTruthy();
        expect(alerted()).toEqual(["payment.fulfil_failed"]);
    });

    it("cancellation", async () => {
        state.commitFails = true;
        expect((await webhook("payment_intent.payment_failed")).status).toBe(200);
        expect(logged("payment.cancel_failed")[0]).toMatchObject({ level: "error", paymentIntentId: PI, orderId: 7 });
    });

    it("losing the race with a re-checkout is not a failure", async () => {
        // found Pending, but cancelled by the time it is locked
        vi.mocked(Order.findByPk).mockImplementation((async () => ({ ...order, status: Status.Cancelled })) as never);
        expect((await webhook("payment_intent.canceled")).status).toBe(200);
        expect(logged("payment.cancel_skipped")[0]).toMatchObject({ level: "info", orderId: 7 });
        expect(alerted()).toEqual([]);
    });

    it("every event received is logged", async () => {
        await webhook("payment_intent.created", "evt_9");
        expect(logged("webhook.received")[0]).toMatchObject({ stripeEventId: "evt_9", type: "payment_intent.created", paymentIntentId: PI });
    });

    it("a bad signature is a warning, without the body", async () => {
        await fetch(`${base}/webhook`, { method: "POST", body: '{"x":"ATTACKER"}', headers: { "content-type": "application/json", "stripe-signature": "t=1,v1=bad" } });
        expect(logged("webhook.signature_invalid")[0]).toMatchObject({ level: "warn" });
        expect(JSON.stringify(state.lines)).not.toContain("ATTACKER");
        expect(alerted()).toEqual([]);
    });
});

function stubCheckout() {
    vi.spyOn(User, "findByPk").mockResolvedValue({ id: 13, role: 0, email: "bob@example.com", tokenVersion: 0 } as never);
    vi.mocked(Cart.findOne).mockResolvedValue({ id: 3, discountCodeId: null } as never);
    vi.spyOn(Address, "findOne").mockResolvedValue({ country: "BG", city: "Sofia", address: "StreetMarker 7" } as never);
    vi.spyOn(CartProduct, "findAll").mockResolvedValue([{ productId: 1, variantId: 11, quantity: 1 }] as never);
    vi.mocked(Order.findAll).mockResolvedValue([]);
    vi.spyOn(Order, "create").mockResolvedValue({ id: 8 } as never);
    vi.spyOn(OrderProduct, "bulkCreate").mockResolvedValue([]);
    vi.spyOn(stripe.paymentIntents, "create").mockResolvedValue({ id: PI, client_secret: `${PI}_secret_X` } as never);
    vi.spyOn(stripe.paymentIntents, "cancel").mockResolvedValue({} as never);
}
const checkout = () =>
    fetch(`${base}/app/cart/create-payment-intent`, {
        method: "POST",
        body: '{"addressId":1}',
        headers: { "content-type": "application/json", authorization: `Bearer ${jwt.sign({ id: 13, role: 0, email: "bob@example.com", tv: 0 }, "test-only")}` },
    });

describe("checkout", () => {
    it("logs the payment, so its id finds the whole story", async () => {
        stubCheckout();
        expect((await checkout()).status).toBe(200);
        // The order line is the variant, with what was bought as it was (snapshots)
        expect(vi.mocked(OrderProduct.bulkCreate).mock.calls[0][0]).toEqual([
            {
                orderId: 8,
                productId: 1,
                variantId: 11,
                quantity: 1,
                priceAtPurchase: 10,
                productName: "Mug",
                variantLabel: null,
                sku: null,
                imageUrl: "mug.jpg",
                supplyPriceAtPurchase: 5,
            },
        ]);
        expect(logged("checkout.intent_created")[0]).toMatchObject({ orderId: 8, paymentIntentId: PI, totalCents: 1000, userId: 13 });
        expect(JSON.stringify(state.lines)).not.toMatch(/secret_X|StreetMarker/);
    });

    it("alerts when an orphaned payment cannot be cancelled", async () => {
        stubCheckout();
        state.commitFails = true;
        vi.mocked(stripe.paymentIntents.cancel).mockRejectedValue(new Error("stripe down"));
        await checkout();
        expect(logged("payment.cancel_failed")[0]).toMatchObject({ level: "error", paymentIntentId: PI, userId: 13 });
    });

    it("an older checkout that cannot be superseded is a warning", async () => {
        stubCheckout();
        vi.mocked(Order.findAll).mockResolvedValue([order] as never);
        vi.spyOn(stripe.paymentIntents, "retrieve").mockRejectedValue(new Error("stripe down"));
        expect((await checkout()).status).toBe(200);
        expect(logged("payment.supersede_failed")[0]).toMatchObject({ level: "warn", orderId: 7 });
    });
});

describe("reconciliation", () => {
    it("T3/B1: runs again after the database failed once", async () => {
        state.beginFails = true;
        await expect(reconcileStaleOrders()).rejects.toThrow("ETIMEDOUT");
        state.beginFails = false;
        order = null;
        state.begun = 0;
        await reconcileStaleOrders();
        expect(state.begun).toBe(1);
    });

    it("has its own context, not the caller's", async () => {
        vi.spyOn(stripe.paymentIntents, "retrieve").mockRejectedValue(new Error("stripe down"));
        await runWithLogContext({ requestId: "someone-else" }, () => reconcileStaleOrders());
        const [line] = logged("payment.reconcile_failed");
        expect(line).toMatchObject({ level: "error", job: "reconciliation", orderId: 7, paymentIntentId: PI });
        expect(line.runId).toBeTruthy();
        expect(line.requestId).toBeUndefined();
        expect(logged("job.completed")[0]).toMatchObject({ job: "reconciliation", count: 1, failedCount: 1 });
    });

    it("a repaired order alerts, with the order in it", async () => {
        vi.spyOn(stripe.paymentIntents, "retrieve").mockResolvedValue({ id: PI, status: "succeeded" } as never);
        await reconcileStaleOrders();
        expect(logged("payment.fulfilled")[0]).toMatchObject({ source: "reconciliation", job: "reconciliation" });
        expect(logged("alert.admin")[0]).toMatchObject({ level: "error", orderId: 7, paymentIntentId: PI, type: "fulfilled_by_reconciliation" });
    });

    it("is quiet when there is nothing to do", async () => {
        order = null;
        await reconcileStaleOrders();
        expect(state.lines).toEqual([]);
    });

    it("says when a run is still busy, and alerts when it is stuck", async () => {
        let release!: () => void;
        vi.spyOn(stripe.paymentIntents, "retrieve").mockImplementation((() => new Promise((resolve) => (release = () => resolve({ status: "processing" } as never)))) as never);
        const first = reconcileStaleOrders();
        await vi.waitFor(() => expect(release).toBeTypeOf("function"));
        const now = Date.now();
        const clock = vi.spyOn(Date, "now").mockReturnValue(now + 16 * 60_000);
        await reconcileStaleOrders();
        expect(logged("job.skipped_still_running")[0]).toMatchObject({ level: "warn", job: "reconciliation" });
        clock.mockReturnValue(now + 46 * 60_000);
        await reconcileStaleOrders();
        expect(logged("job.stuck")[0]).toMatchObject({ level: "error", job: "reconciliation" });
        release();
        await first;
    });
});

describe("outbox", () => {
    const row = (attempts: number, type = "refund.order", payload: object = { orderId: 7, paymentIntentId: PI }) => ({ id: 55, type, attempts, status: "pending", payload });

    it("a retry is a warning with the stack (T11)", async () => {
        vi.mocked(Outbox.findAll).mockResolvedValue([row(0)] as never);
        vi.spyOn(stripe.refunds, "create").mockRejectedValue(new Error("stripe down"));
        await processOutboxBatch();
        const [line] = logged("outbox.retry");
        expect(line).toMatchObject({ level: "warn", outboxId: 55, type: "refund.order", orderId: 7, paymentIntentId: PI, attempt: 1 });
        expect(line.err.stack).toContain("    at ");
        expect(alerted()).toEqual([]);
    });

    it("giving up is one alert, and still e-mails the admin", async () => {
        vi.mocked(Outbox.findAll).mockResolvedValue([row(5)] as never);
        vi.spyOn(stripe.refunds, "create").mockRejectedValue(new Error("stripe down"));
        await processOutboxBatch();
        expect(alerted()).toEqual(["outbox.failed"]);
        expect(logged("outbox.failed")[0]).toMatchObject({ outboxId: 55, orderId: 7, type: "refund.order" });
        expect(logged("alert.admin")[0]).toMatchObject({ level: "info", outboxId: 55 });
        expect(vi.mocked(Outbox.findOrCreate).mock.calls[0][0].where).toEqual({ dedupeKey: "alert-outbox-failed-55" });
    });

    it("T9: a failed alert e-mail alerts through Sentry", async () => {
        process.env.ADMIN_ALERT_EMAIL = "ops@example.com";
        const mailer = (await import("./config/mailer")).default;
        vi.spyOn(mailer, "sendMail").mockRejectedValue(new Error("brevo down"));
        vi.mocked(Outbox.findAll).mockResolvedValue([row(5, "alert.admin", { subject: "s", message: "m" })] as never);
        await processOutboxBatch();
        process.env.ADMIN_ALERT_EMAIL = "";
        expect(alerted()).toEqual(["outbox.failed"]);
    });

    it("success is logged", async () => {
        vi.mocked(Outbox.findAll).mockResolvedValue([row(0)] as never);
        vi.spyOn(stripe.refunds, "create").mockResolvedValue({} as never);
        await processOutboxBatch();
        expect(logged("outbox.done")[0]).toMatchObject({ level: "info", outboxId: 55, paymentIntentId: PI });
    });

    it("does not claim an e-mail that was never configured", async () => {
        vi.mocked(Outbox.findAll).mockResolvedValue([row(0, "alert.admin", { subject: "s", message: "m" })] as never);
        await processOutboxBatch();
        expect(logged("outbox.done")[0]).toMatchObject({ reason: "email_not_configured" });
    });

    it("never logs under the request that kicked it", async () => {
        vi.mocked(Outbox.findAll).mockRejectedValue(new Error("db down"));
        runWithLogContext({ requestId: "someone-else", userId: 99 }, () => kickOutbox());
        await vi.waitFor(() => expect(logged("job.failed")).toHaveLength(1));
        const [line] = logged("job.failed");
        expect(line).toMatchObject({ level: "error", job: "outbox" });
        expect(line.runId).toBeTruthy();
        expect([line.requestId, line.userId]).toEqual([undefined, undefined]);
    });
});
