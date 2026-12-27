import { Op, Transaction } from "sequelize";
import { Outbox } from "../models/outbox.model";
import { Order } from "../models/order.model";
import { OrderProduct } from "../models/orderProduct.model";
import { Product } from "../models/product.model";
import { User } from "../models/user.model";
import { OrderStatuses } from "../enums/order-enums.enum";
import stripe from "../config/stripe";
import mailer from "../config/mailer";
import { createBusyReporter, runAsJob } from "../lib/jobs";
import { logger } from "../lib/logger";
import { sanitizeError } from "../lib/sanitize";
import {
    sendOrderCancelledEmail,
    sendOrderConfirmationEmail,
    sendOrderDeliveredEmail,
    sendOrderShippedEmail,
} from "./email.service";

// ── Outbox types ──────────────────────────────────────────────────────────────
export type OutboxType = "refund.order" | "email.order_confirmation" | "email.order_status" | "alert.admin";

export interface OutboxPayloads {
    "refund.order": { orderId: number; paymentIntentId: string };
    "email.order_confirmation": { orderId: number };
    "email.order_status": { orderId: number; status: OrderStatuses };
    "alert.admin": { subject: string; message: string };
}

// ── Tuning ────────────────────────────────────────────────────────────────────
const POLL_INTERVAL_MS = 10_000;
const BATCH_SIZE = 20;
const CLAIM_TIMEOUT_MS = 5 * 60_000; // a "processing" row older than this was abandoned (crash) and is retried
// Delay before retry N (1st retry after 1 min, ...). After the last one the row is marked "failed".
const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3_600_000, 6 * 3_600_000];
const MAX_ATTEMPTS = RETRY_DELAYS_MS.length + 1;

// ── Enqueue ───────────────────────────────────────────────────────────────────
// Call inside the transaction that causes the side effect, so both commit (or roll back) together.
// With a dedupeKey the same side effect is enqueued at most once (e.g. one refund per order).
export async function enqueue<T extends OutboxType>(
    type: T,
    payload: OutboxPayloads[T],
    options: { dedupeKey?: string; transaction?: Transaction } = {},
): Promise<void> {
    const values = { type, payload: payload as unknown as Record<string, unknown>, dedupeKey: options.dedupeKey ?? null };
    if (options.dedupeKey) {
        await Outbox.findOrCreate({ where: { dedupeKey: options.dedupeKey }, defaults: values, transaction: options.transaction });
    } else {
        await Outbox.create(values, { transaction: options.transaction });
    }
}

// What an admin alert is about. `type` or an id must differ between alerts that must not be merged.
export interface AlertAbout {
    type: string;
    orderId?: number;
    outboxId?: number;
    paymentIntentId?: string;
}

// An alert goes to the log and Sentry at once, and by e-mail through the outbox (retried like
// everything else). The first does not depend on MySQL or Brevo, so it also works when they are down.
// alreadyReported: the caller logged the error itself, so this must not notify a second time.
export function enqueueAdminAlert(
    subject: string,
    message: string,
    options: { about: AlertAbout; alreadyReported?: boolean; dedupeKey?: string; transaction?: Transaction },
) {
    const { about, alreadyReported, ...enqueueOptions } = options;
    const fields = { event: "alert.admin", ...about, subject, reason: message };
    if (alreadyReported) logger.info(fields, subject);
    else logger.error(fields, subject);
    return enqueue("alert.admin", { subject, message }, enqueueOptions);
}

// ── Handlers ──────────────────────────────────────────────────────────────────
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

async function orderWithEmail(orderId: number) {
    const order = await Order.findByPk(orderId);
    if (!order) throw new Error(`Order ${orderId} not found`);
    const user = await User.findByPk(order.userId, { attributes: ["email"] });
    if (!user) throw new Error(`User ${order.userId} of order ${orderId} not found`);
    return { order, email: user.email };
}

const handlers: { [K in OutboxType]: (payload: OutboxPayloads[K]) => Promise<void> } = {
    "refund.order": async ({ orderId, paymentIntentId }) => {
        try {
            // Idempotency key: retries of this row can never refund twice.
            await stripe.refunds.create({ payment_intent: paymentIntentId }, { idempotencyKey: `refund-order-${orderId}` });
        } catch (err) {
            const code = (err as { code?: string }).code;
            if (code === "charge_already_refunded") return; // already done (e.g. in the Stripe dashboard)
            throw err;
        }
    },

    "email.order_confirmation": async ({ orderId }) => {
        const { order, email } = await orderWithEmail(orderId);
        const lines = await OrderProduct.findAll({ where: { orderId }, include: [{ model: Product, attributes: ["name"] }] });
        const items = lines.map((l) => ({
            name: (l as OrderProduct & { Product?: Product }).Product?.name ?? "Unknown product",
            quantity: l.quantity,
            priceAtPurchase: Number(l.priceAtPurchase),
        }));
        await sendOrderConfirmationEmail(
            email,
            order.id,
            items,
            Number(order.totalAmount),
            order.shippingAddress,
            order.discountAmount !== null ? Number(order.discountAmount) : undefined,
        );
    },

    "email.order_status": async ({ orderId, status }) => {
        const { email } = await orderWithEmail(orderId);
        if (status === OrderStatuses.Shipped) return sendOrderShippedEmail(email, orderId);
        if (status === OrderStatuses.Delivered) return sendOrderDeliveredEmail(email, orderId);
        if (status === OrderStatuses.Cancelled) return sendOrderCancelledEmail(email, orderId);
        throw new Error(`No email for order status ${status}`);
    },

    "alert.admin": async ({ subject, message }) => {
        const to = process.env.ADMIN_ALERT_EMAIL;
        if (!to) return; // already logged, and sent to Sentry, by enqueueAdminAlert
        await mailer.sendMail({ to, subject: `[Vendo alert] ${subject}`, html: `<p>${escapeHtml(message)}</p>` });
    },
};

// ── Worker ────────────────────────────────────────────────────────────────────
let runningSince: number | null = null;
const reportBusy = createBusyReporter("outbox", { warnAfterMs: 60_000, stuckAfterMs: 15 * 60_000 });

function rowFields(row: Outbox) {
    const { orderId, paymentIntentId } = (row.payload ?? {}) as { orderId?: number; paymentIntentId?: string };
    return { outboxId: row.id, type: row.type, orderId, paymentIntentId };
}

async function processRow(row: Outbox): Promise<void> {
    const now = new Date();
    // Atomic claim: only one worker (or instance) wins the row.
    const [claimed] = await Outbox.update(
        { status: "processing", lockedUntil: new Date(now.getTime() + CLAIM_TIMEOUT_MS) },
        { where: { id: row.id, status: row.status, attempts: row.attempts } },
    );
    if (claimed === 0) return;

    const attempts = row.attempts + 1;
    try {
        const handler = handlers[row.type as OutboxType] as ((p: unknown) => Promise<void>) | undefined;
        if (!handler) throw new Error(`Unknown outbox type "${row.type}"`);
        await handler(row.payload);
        await Outbox.update({ status: "done", attempts, lockedUntil: null, lastError: null, processedAt: new Date() }, { where: { id: row.id } });
        const notEmailed = row.type === "alert.admin" && !process.env.ADMIN_ALERT_EMAIL;
        logger.info({ event: "outbox.done", ...rowFields(row), attempt: attempts, reason: notEmailed ? "email_not_configured" : undefined }, "Side effect done");
    } catch (err) {
        const lastError = err instanceof Error ? err.message : String(err); // raw: only stored in the Outbox row
        const safeError = sanitizeError(err).message; // for the alert e-mail
        if (attempts >= MAX_ATTEMPTS) {
            await Outbox.update({ status: "failed", attempts, lockedUntil: null, lastError }, { where: { id: row.id } });
            logger.error({ event: "outbox.failed", ...rowFields(row), attempt: attempts, err }, "Side effect failed for good");
            if (row.type !== "alert.admin") {
                await enqueueAdminAlert(
                    `Side effect failed: ${row.type}`,
                    `Outbox #${row.id} (${row.type}, payload ${JSON.stringify(row.payload)}) failed ${attempts} times. Last error: ${safeError}. Manual action required.`,
                    { about: rowFields(row), alreadyReported: true, dedupeKey: `alert-outbox-failed-${row.id}` },
                );
            }
        } else {
            const delay = RETRY_DELAYS_MS[attempts - 1];
            await Outbox.update(
                { status: "pending", attempts, lockedUntil: null, lastError, nextAttemptAt: new Date(Date.now() + delay) },
                { where: { id: row.id } },
            );
            logger.warn({ event: "outbox.retry", ...rowFields(row), attempt: attempts, retryInMs: delay, err }, "Side effect failed, will retry");
        }
    }
}

export async function processOutboxBatch(): Promise<void> {
    if (runningSince !== null) return reportBusy(runningSince); // never overlap runs
    runningSince = Date.now();
    try {
        const now = new Date();
        const due = await Outbox.findAll({
            where: {
                [Op.or]: [
                    { status: "pending", nextAttemptAt: { [Op.lte]: now } },
                    { status: "processing", lockedUntil: { [Op.lt]: now } },
                ],
            },
            order: [["id", "ASC"]],
            limit: BATCH_SIZE,
        });
        for (const row of due) await processRow(row);
    } finally {
        runningSince = null;
    }
}

// Process soon (e.g. right after a transaction that enqueued something committed).
export function kickOutbox(): void {
    // Its own context: this is often called by a request, and the rows belong to other customers too.
    runAsJob("outbox", () =>
        setImmediate(() => processOutboxBatch().catch((err) => logger.error({ event: "job.failed", job: "outbox", err }, "Outbox run failed"))),
    );
}

export function startOutboxWorker(): void {
    kickOutbox();
    setInterval(kickOutbox, POLL_INTERVAL_MS);
    logger.info({ event: "job.started", job: "outbox" }, `Outbox worker started (every ${POLL_INTERVAL_MS / 1000}s)`);
}
