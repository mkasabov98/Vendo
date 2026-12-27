import { Transaction } from "sequelize";
import sequelize from "../config/database";
import { Order } from "../models/order.model";
import { OrderProduct } from "../models/orderProduct.model";
import { OrderStatusHistory } from "../models/orderStatusHistory.model";
import { Outbox } from "../models/outbox.model";
import { Product } from "../models/product.model";
import { Cart } from "../models/cart.model";
import { CartProduct } from "../models/cartProduct.model";
import { consumeRedemption, releaseRedemption } from "./promotions/promotion.service";
import { OrderActorType, OrderStatuses, canTransition } from "../enums/order-enums.enum";
import { ConflictError, NotFoundError } from "../errors/AppError";
import { enqueue, kickOutbox } from "./outbox.service";
import { logger } from "../lib/logger";

// The ONLY place an order's status changes. Admin status updates, customer cancellations, the
// Stripe webhook and the reconciliation job all call transitionOrder(), so every path gets the same
// rules (ORDER_TRANSITION_RULES), locking, history and side effects.

export interface OrderActor {
    type: OrderActorType;
    id?: number | null;
}

// A transaction plus what to log once it has really committed. Sequelize's t.afterCommit() cannot be
// used for that: its hooks also run when COMMIT fails.
interface LoggedTransaction {
    t: Transaction;
    whenCommitted: (log: () => void) => void;
}

interface TransitionOptions {
    reason?: string;
    transaction?: LoggedTransaction; // join the caller's transaction (fulfilOrder)
    refundPayment?: boolean; // Pending -> Cancelled after the payment was captured (e.g. no stock left)
}

const refundKey = (orderId: number) => `refund-order-${orderId}`;

const STATUS_LABEL: Record<OrderStatuses, string> = {
    [OrderStatuses.Pending]: "Pending",
    [OrderStatuses.Paid]: "Paid",
    [OrderStatuses.Shipped]: "Shipped",
    [OrderStatuses.Delivered]: "Delivered",
    [OrderStatuses.Cancelled]: "Cancelled",
};

async function inTransaction<T>(existing: LoggedTransaction | undefined, work: (tx: LoggedTransaction) => Promise<T>): Promise<T> {
    if (existing) return work(existing); // its owner logs when it commits
    const logs: (() => void)[] = [];
    const result = await sequelize.transaction((t) => work({ t, whenCommitted: (log) => void logs.push(log) }));
    logs.forEach((log) => log()); // only reached when COMMIT succeeded
    return result;
}

export async function transitionOrder(orderId: number, to: OrderStatuses, actor: OrderActor, options: TransitionOptions = {}): Promise<Order> {
    return inTransaction(options.transaction, async ({ t, whenCommitted }) => {
        // Row lock: concurrent changes to the same order wait here, then re-check the rules against
        // the status the first one committed (no more "last write wins").
        const order = await Order.findByPk(orderId, { transaction: t, lock: t.LOCK.UPDATE });
        if (!order || (actor.type === "customer" && order.userId !== actor.id)) {
            throw new NotFoundError("Order not found");
        }

        const from = order.status as OrderStatuses;
        if (!canTransition(from, to, actor.type)) {
            throw new ConflictError(
                from === to
                    ? `Order #${order.id} is already ${STATUS_LABEL[to]}.`
                    : `Order #${order.id} is ${STATUS_LABEL[from]} and cannot be changed to ${STATUS_LABEL[to]}. Please refresh.`,
            );
        }

        await order.update({ status: to }, { transaction: t });
        await OrderStatusHistory.create(
            { orderId: order.id, fromStatus: from, toStatus: to, actorType: actor.type, actorId: actor.id ?? null, reason: options.reason ?? null },
            { transaction: t },
        );

        const { refundQueued } = await applySideEffects(order, from, to, options, t);

        const ids = { orderId: order.id, paymentIntentId: order.stripePaymentIntentId };
        whenCommitted(() => {
            logger.info(
                { event: "order.status_changed", ...ids, from: STATUS_LABEL[from], to: STATUS_LABEL[to], actorType: actor.type, reason: options.reason },
                "Order status changed",
            );
            if (refundQueued) logger.warn({ event: "payment.refund_queued", ...ids, reason: options.reason }, "Refund queued");
        });
        t.afterCommit(() => kickOutbox());
        return order;
    });
}

async function applySideEffects(order: Order, from: OrderStatuses, to: OrderStatuses, options: TransitionOptions, t: Transaction): Promise<{ refundQueued: boolean }> {
    let refundQueued = false;
    if (to === OrderStatuses.Shipped || to === OrderStatuses.Delivered) {
        await enqueue("email.order_status", { orderId: order.id, status: to }, { dedupeKey: `email-order-${order.id}-status-${to}`, transaction: t });
        return { refundQueued };
    }
    if (to !== OrderStatuses.Cancelled) return { refundQueued };

    const paymentCaptured = from === OrderStatuses.Paid || from === OrderStatuses.Shipped || options.refundPayment === true;

    if (from === OrderStatuses.Paid || from === OrderStatuses.Shipped) {
        // Stock was taken when the payment succeeded: give it back. Products deactivated because they
        // sold out stay inactive — reactivating them is the admin's decision.
        const lines = await OrderProduct.findAll({ where: { orderId: order.id }, order: [["productId", "ASC"]], transaction: t });
        for (const line of lines) {
            await Product.increment("stock", { by: line.quantity, where: { id: line.productId }, transaction: t });
        }
    }

    if (from === OrderStatuses.Pending) {
        // The order never completed: the customer gets the discount code use back.
        await releaseRedemption(order.id, t);
    }

    if (paymentCaptured) {
        if (order.stripePaymentIntentId) {
            await enqueue(
                "refund.order",
                { orderId: order.id, paymentIntentId: order.stripePaymentIntentId },
                { dedupeKey: refundKey(order.id), transaction: t },
            );
            refundQueued = true;
        }
        await enqueue(
            "email.order_status",
            { orderId: order.id, status: OrderStatuses.Cancelled },
            { dedupeKey: `email-order-${order.id}-status-${OrderStatuses.Cancelled}`, transaction: t },
        );
    }
    return { refundQueued };
}

// Completes a paid order: Pending -> Paid, take the stock, clear the cart, consume the discount code
// and queue the confirmation email — or, if stock ran out in the meantime, cancel and refund.
// Shared by the Stripe webhook and the reconciliation job (missed webhooks).
export type FulfilResult = "fulfilled" | "cancelled_insufficient_stock" | "ignored";

export async function fulfilOrder(paymentIntentId: string, source: "webhook" | "reconciliation"): Promise<{ result: FulfilResult; orderId?: number }> {
    return inTransaction(undefined, async (tx) => {
        const { t, whenCommitted } = tx;
        // Locked: a duplicate webhook delivery (or the reconciliation job) waits here and then sees
        // the order is no longer Pending.
        const order = await Order.findOne({ where: { stripePaymentIntentId: paymentIntentId }, transaction: t, lock: t.LOCK.UPDATE });
        if (!order || order.status !== OrderStatuses.Pending) {
            await logNotFulfillable(paymentIntentId, source, order, tx);
            return { result: "ignored" as const, orderId: order?.id };
        }

        const lines = await OrderProduct.findAll({ where: { orderId: order.id }, order: [["productId", "ASC"]], transaction: t });
        // Lock all products in one query, in id order (consistent lock order avoids deadlocks).
        const products = await Product.findAll({
            where: { id: lines.map((l) => l.productId) },
            order: [["id", "ASC"]],
            lock: t.LOCK.UPDATE,
            transaction: t,
        });
        const productById = new Map(products.map((p) => [p.id, p]));

        const shortage = lines.some((l) => {
            const p = productById.get(l.productId);
            return !p || p.stock < l.quantity;
        });
        if (shortage) {
            await transitionOrder(order.id, OrderStatuses.Cancelled, { type: "system" }, { transaction: tx, reason: "insufficient_stock", refundPayment: true });
            return { result: "cancelled_insufficient_stock" as const, orderId: order.id };
        }

        await transitionOrder(order.id, OrderStatuses.Paid, { type: "system" }, {
            transaction: tx,
            reason: source === "webhook" ? "payment_succeeded" : "payment_succeeded_missed_webhook",
        });

        for (const line of lines) {
            await Product.decrement("stock", { by: line.quantity, where: { id: line.productId }, transaction: t });
            await Product.update({ isActive: false }, { where: { id: line.productId, stock: 0 }, transaction: t });
        }

        const userCart = await Cart.findOne({ where: { userId: order.userId }, transaction: t });
        if (userCart) {
            await CartProduct.destroy({ where: { cartId: userCart.id }, transaction: t });
            await userCart.update({ discountCodeId: null }, { transaction: t });
        }

        await consumeRedemption(order.id, t); // no-op for orders without a discount code

        await enqueue("email.order_confirmation", { orderId: order.id }, { dedupeKey: `email-order-${order.id}-confirmation`, transaction: t });
        whenCommitted(() =>
            logger.info({ event: "payment.fulfilled", orderId: order.id, userId: order.userId, paymentIntentId, source }, "Order fulfilled"),
        );
        return { result: "fulfilled" as const, orderId: order.id };
    });
}

// A successful payment whose order is not Pending: either a repeated delivery (harmless), or money
// taken that no order will use (someone must act). Cancelled alone does not tell them apart: an order
// cancelled after payment has its refund queued, and Stripe may still deliver the event again.
async function logNotFulfillable(paymentIntentId: string, source: string, order: Order | null, { t, whenCommitted }: LoggedTransaction) {
    if (!order) {
        whenCommitted(() => logger.error({ event: "payment.without_fulfillable_order", paymentIntentId, source, reason: "no_order" }, "Paid, but there is no order"));
        return;
    }
    const status = order.status as OrderStatuses;
    const fields = { orderId: order.id, paymentIntentId, source, orderStatus: STATUS_LABEL[status] };
    const handled = status !== OrderStatuses.Cancelled || (await Outbox.findOne({ where: { dedupeKey: refundKey(order.id) }, transaction: t })) !== null;

    whenCommitted(() => {
        if (handled) logger.info({ event: "payment.duplicate_delivery", ...fields }, "Payment was already handled");
        else logger.error({ event: "payment.without_fulfillable_order", ...fields, reason: "cancelled_without_refund" }, "Paid, but the order is cancelled and no refund is queued");
    });
}
