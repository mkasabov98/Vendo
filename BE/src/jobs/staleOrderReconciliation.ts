import { Op, QueryTypes, WhereOptions } from "sequelize";
import sequelize from "../config/database";
import stripe from "../config/stripe";
import { Order } from "../models/order.model";
import { OrderStatuses } from "../enums/order-enums.enum";
import { fulfilOrder, transitionOrder } from "../services/orders.service";
import { enqueueAdminAlert } from "../services/outbox.service";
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

let running = false;

async function reconcileOrder(order: Order): Promise<void> {
    const pi = await stripe.paymentIntents.retrieve(order.stripePaymentIntentId);

    if (pi.status === "succeeded") {
        const { result } = await fulfilOrder(pi.id, "reconciliation");
        if (result === "fulfilled") {
            await enqueueAdminAlert(
                `Order #${order.id} fulfilled by reconciliation`,
                `Order #${order.id} was paid (PaymentIntent ${pi.id}) but stayed Pending because the Stripe webhook was missed. ` +
                    `It has now been fulfilled automatically (stock taken, confirmation email queued). Check the webhook configuration.`,
                { dedupeKey: `alert-reconciled-order-${order.id}` },
            );
        } else if (result === "cancelled_insufficient_stock") {
            await enqueueAdminAlert(
                `Order #${order.id} refunded by reconciliation`,
                `Order #${order.id} was paid (PaymentIntent ${pi.id}) but the Stripe webhook was missed, and there is no longer enough stock. ` +
                    `It was cancelled and a refund was queued.`,
                { dedupeKey: `alert-reconciled-order-${order.id}` },
            );
        }
        return;
    }

    if (pi.status === "processing") return; // still in flight

    // canceled, requires_payment_method, requires_action, ... -> the customer never paid
    try {
        await transitionOrder(order.id, OrderStatuses.Cancelled, { type: "system" }, { reason: `stale_payment_${pi.status}` });
        console.log(`[reconciliation] Cancelled stale order ${order.id} (PI status: ${pi.status})`);
    } catch (err) {
        if (err instanceof ConflictError) return; // status changed meanwhile (e.g. the webhook arrived) — nothing to do
        throw err;
    }
}

export async function reconcileStaleOrders(): Promise<void> {
    if (running) return; // a slow run must not overlap with the next one
    running = true;

    // Only one instance runs the job at a time. GET_LOCK belongs to a DB connection, so the lock is
    // taken and released inside one transaction (= one pinned connection) kept open for the run.
    const lockTx = await sequelize.transaction();
    try {
        const [lock] = await sequelize.query<{ acquired: number }>("SELECT GET_LOCK(:name, 0) AS acquired", {
            replacements: { name: LOCK_NAME },
            type: QueryTypes.SELECT,
            transaction: lockTx,
        });
        if (Number(lock?.acquired) !== 1) return; // another instance is running it

        try {
            const staleOrders = await Order.findAll({
                // createdAt is a timestamp column not declared in OrderAttributes, hence the cast
                where: { status: OrderStatuses.Pending, createdAt: { [Op.lt]: new Date(Date.now() - STALE_THRESHOLD_MS) } } as WhereOptions,
                order: [["createdAt", "ASC"]],
                limit: BATCH_SIZE,
            });
            if (staleOrders.length > 0) console.log(`[reconciliation] Found ${staleOrders.length} stale pending order(s)`);

            for (const order of staleOrders) {
                try {
                    await reconcileOrder(order);
                } catch (err) {
                    console.error(`[reconciliation] Failed to reconcile order ${order.id}:`, err);
                }
            }
        } finally {
            await sequelize.query("SELECT RELEASE_LOCK(:name)", { replacements: { name: LOCK_NAME }, transaction: lockTx });
        }
    } finally {
        await lockTx.commit().catch(() => undefined);
        running = false;
    }
}

export function startStaleOrderReconciliation(): void {
    const run = () => reconcileStaleOrders().catch((err) => console.error("[reconciliation] Unhandled error in reconciliation job:", err));
    setTimeout(run, FIRST_RUN_DELAY_MS);
    setInterval(run, INTERVAL_MS);
    console.log(
        `[reconciliation] Stale order reconciliation job started (first run in ${FIRST_RUN_DELAY_MS / 1000}s, then every ${INTERVAL_MS / 60000} min)`,
    );
}
