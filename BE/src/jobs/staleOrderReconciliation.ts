import { Op, QueryTypes, WhereOptions } from "sequelize";
import sequelize from "../config/database";
import stripe from "../config/stripe";
import { Order } from "../models/order.model";
import { OrderStatuses } from "../enums/order-enums.enum";
import { fulfilOrder, transitionOrder } from "../services/orders.service";
import { enqueueAdminAlert } from "../services/outbox.service";
import { createBusyReporter, runAsJob } from "../lib/jobs";
import { logger } from "../lib/logger";
import { ConflictError } from "../errors/AppError";

// Finds orders stuck in Pending (customer left checkout, or the Stripe webhook never arrived) and
// settles them with Stripe as the source of truth:
//   PaymentIntent succeeded  -> fulfil the order (same code as the webhook) + alert the admin
//   PaymentIntent processing -> check again next run
//   anything else            -> cancel the order (releases the discount code)

const STALE_THRESHOLD_MS = 30 * 60 * 1000; // Pending for 30+ minutes
const INTERVAL_MS = 15 * 60 * 1000; // run every 15 minutes
const FIRST_RUN_DELAY_MS = 60 * 1000; // first run 1 minute after boot (deploys no longer postpone it by 15 min)
const BATCH_SIZE = 50; // orders per run
const LOCK_NAME = "vendo_stale_order_reconciliation";

let runningSince: number | null = null;
// Warn at the first skipped interval, alert from the third.
const reportBusy = createBusyReporter("reconciliation", { warnAfterMs: INTERVAL_MS, stuckAfterMs: 3 * INTERVAL_MS });

async function reconcileOrder(order: Order): Promise<void> {
    const pi = await stripe.paymentIntents.retrieve(order.stripePaymentIntentId);

    if (pi.status === "succeeded") {
        const { result } = await fulfilOrder(pi.id, "reconciliation");
        if (result === "fulfilled") {
            await enqueueAdminAlert(
                `Order #${order.id} fulfilled by reconciliation`,
                `Order #${order.id} was paid (PaymentIntent ${pi.id}) but stayed Pending because the Stripe webhook was missed. ` +
                    `It has now been fulfilled automatically (stock taken, confirmation email queued). Check the webhook configuration.`,
                { about: { type: "fulfilled_by_reconciliation", orderId: order.id, paymentIntentId: pi.id }, dedupeKey: `alert-reconciled-order-${order.id}` },
            );
        } else if (result === "cancelled_insufficient_stock") {
            await enqueueAdminAlert(
                `Order #${order.id} refunded by reconciliation`,
                `Order #${order.id} was paid (PaymentIntent ${pi.id}) but the Stripe webhook was missed, and there is no longer enough stock. ` +
                    `It was cancelled and a refund was queued.`,
                { about: { type: "refunded_by_reconciliation", orderId: order.id, paymentIntentId: pi.id }, dedupeKey: `alert-reconciled-order-${order.id}` },
            );
        }
        return;
    }

    if (pi.status === "processing") return; // still in flight

    // canceled, requires_payment_method, requires_action, ... -> the customer never paid
    try {
        await transitionOrder(order.id, OrderStatuses.Cancelled, { type: "system" }, { reason: `stale_payment_${pi.status}` });
    } catch (err) {
        if (err instanceof ConflictError) return; // status changed meanwhile (e.g. the webhook arrived) — nothing to do
        throw err;
    }
}

export async function reconcileStaleOrders(): Promise<void> {
    return runAsJob("reconciliation", runOnce);
}

async function runOnce(): Promise<void> {
    if (runningSince !== null) return reportBusy(runningSince); // a slow run must not overlap with the next one
    const started = Date.now();
    runningSince = started;

    try {
        // Only one instance runs the job at a time. GET_LOCK belongs to a DB connection, so the lock is
        // taken and released inside one transaction (= one pinned connection) kept open for the run.
        // Inside the try: when this fails, the job must still run next time.
        const lockTx = await sequelize.transaction();
        try {
            const [lock] = await sequelize.query<{ acquired: number }>("SELECT GET_LOCK(:name, 0) AS acquired", {
                replacements: { name: LOCK_NAME },
                type: QueryTypes.SELECT,
                transaction: lockTx,
            });
            if (Number(lock?.acquired) !== 1) {
                // normal with several instances; on a single one it means the lock leaked
                logger.info({ event: "job.skipped_lock_held", job: "reconciliation" }, "Skipped: the lock is held elsewhere");
                return;
            }

            try {
                const staleOrders = await Order.findAll({
                    // createdAt is a timestamp column not declared in OrderAttributes, hence the cast
                    where: { status: OrderStatuses.Pending, createdAt: { [Op.lt]: new Date(Date.now() - STALE_THRESHOLD_MS) } } as WhereOptions,
                    order: [["createdAt", "ASC"]],
                    limit: BATCH_SIZE,
                });

                let failedCount = 0;
                for (const order of staleOrders) {
                    try {
                        await reconcileOrder(order);
                    } catch (err) {
                        failedCount++;
                        logger.error(
                            { event: "payment.reconcile_failed", orderId: order.id, paymentIntentId: order.stripePaymentIntentId, err },
                            "Could not reconcile an order",
                        );
                    }
                }
                if (staleOrders.length > 0) {
                    logger.info(
                        { event: "job.completed", count: staleOrders.length, failedCount, durationMs: Date.now() - started },
                        "Reconciliation run finished",
                    );
                }
            } finally {
                await sequelize.query("SELECT RELEASE_LOCK(:name)", { replacements: { name: LOCK_NAME }, transaction: lockTx });
            }
        } finally {
            await lockTx.commit().catch((err) => logger.warn({ event: "job.lock_release_failed", err }, "Could not close the lock's transaction"));
        }
    } finally {
        runningSince = null;
    }
}

export function startStaleOrderReconciliation(): void {
    const run = () =>
        runAsJob("reconciliation", () =>
            runOnce().catch((err) => logger.error({ event: "job.failed", job: "reconciliation", err }, "Reconciliation run failed")),
        );
    setTimeout(run, FIRST_RUN_DELAY_MS);
    setInterval(run, INTERVAL_MS);
    logger.info(
        { event: "job.started", job: "reconciliation" },
        `Reconciliation started (first run in ${FIRST_RUN_DELAY_MS / 1000}s, then every ${INTERVAL_MS / 60000} min)`,
    );
}
