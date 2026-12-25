import { Transaction } from "sequelize";
import sequelize from "../config/database";
import { Order } from "../models/order.model";
import { OrderProduct } from "../models/orderProduct.model";
import { OrderStatusHistory } from "../models/orderStatusHistory.model";
import { Product } from "../models/product.model";
import { Cart } from "../models/cart.model";
import { CartProduct } from "../models/cartProduct.model";
import { DiscountCode } from "../models/discountCode.model";
import { OrderActorType, OrderStatuses, canTransition } from "../enums/order-enums.enum";
import { ConflictError, NotFoundError } from "../errors/AppError";
import { enqueue, kickOutbox } from "./outbox.service";

// The ONLY place an order's status changes. Admin status updates, customer cancellations, the
// Stripe webhook and the reconciliation job all call transitionOrder(), so every path gets the same
// rules (ORDER_TRANSITION_RULES), locking, history and side effects.

export interface OrderActor {
    type: OrderActorType;
    id?: number | null;
}

interface TransitionOptions {
    reason?: string;
    transaction?: Transaction; // join the caller's transaction (e.g. fulfilOrder)
    refundPayment?: boolean; // Pending -> Cancelled after the payment was captured (e.g. no stock left)
}

const STATUS_LABEL: Record<OrderStatuses, string> = {
    [OrderStatuses.Pending]: "Pending",
    [OrderStatuses.Paid]: "Paid",
    [OrderStatuses.Shipped]: "Shipped",
    [OrderStatuses.Delivered]: "Delivered",
    [OrderStatuses.Cancelled]: "Cancelled",
};

const inTransaction = <T>(existing: Transaction | undefined, work: (t: Transaction) => Promise<T>): Promise<T> =>
    existing ? work(existing) : sequelize.transaction(work);

export async function transitionOrder(orderId: number, to: OrderStatuses, actor: OrderActor, options: TransitionOptions = {}): Promise<Order> {
    return inTransaction(options.transaction, async (t) => {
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

        await applySideEffects(order, from, to, options, t);

        t.afterCommit(() => kickOutbox());
        return order;
    });
}

async function applySideEffects(order: Order, from: OrderStatuses, to: OrderStatuses, options: TransitionOptions, t: Transaction) {
    if (to === OrderStatuses.Shipped || to === OrderStatuses.Delivered) {
        await enqueue("email.order_status", { orderId: order.id, status: to }, { dedupeKey: `email-order-${order.id}-status-${to}`, transaction: t });
        return;
    }
    if (to !== OrderStatuses.Cancelled) return;

    const paymentCaptured = from === OrderStatuses.Paid || from === OrderStatuses.Shipped || options.refundPayment === true;

    if (from === OrderStatuses.Paid || from === OrderStatuses.Shipped) {
        // Stock was taken when the payment succeeded: give it back. Products deactivated because they
        // sold out stay inactive — reactivating them is the admin's decision.
        const lines = await OrderProduct.findAll({ where: { orderId: order.id }, order: [["productId", "ASC"]], transaction: t });
        for (const line of lines) {
            await Product.increment("stock", { by: line.quantity, where: { id: line.productId }, transaction: t });
        }
    }

    if (from === OrderStatuses.Pending && order.discountCodeId) {
        // The order never completed: the customer gets their discount code back.
        await DiscountCode.update({ used: false, orderId: null }, { where: { id: order.discountCodeId }, transaction: t });
    }

    if (paymentCaptured) {
        if (order.stripePaymentIntentId) {
            await enqueue(
                "refund.order",
                { orderId: order.id, paymentIntentId: order.stripePaymentIntentId },
                { dedupeKey: `refund-order-${order.id}`, transaction: t },
            );
        }
        await enqueue(
            "email.order_status",
            { orderId: order.id, status: OrderStatuses.Cancelled },
            { dedupeKey: `email-order-${order.id}-status-${OrderStatuses.Cancelled}`, transaction: t },
        );
    }
}

// Completes a paid order: Pending -> Paid, take the stock, clear the cart, consume the discount code
// and queue the confirmation email — or, if stock ran out in the meantime, cancel and refund.
// Shared by the Stripe webhook and the reconciliation job (missed webhooks).
export type FulfilResult = "fulfilled" | "cancelled_insufficient_stock" | "ignored";

export async function fulfilOrder(paymentIntentId: string, source: "webhook" | "reconciliation"): Promise<{ result: FulfilResult; orderId?: number }> {
    return sequelize.transaction(async (t) => {
        // Locked: a duplicate webhook delivery (or the reconciliation job) waits here and then sees
        // the order is no longer Pending.
        const order = await Order.findOne({ where: { stripePaymentIntentId: paymentIntentId }, transaction: t, lock: t.LOCK.UPDATE });
        if (!order || order.status !== OrderStatuses.Pending) return { result: "ignored" as const, orderId: order?.id };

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
            await transitionOrder(order.id, OrderStatuses.Cancelled, { type: "system" }, { transaction: t, reason: "insufficient_stock", refundPayment: true });
            console.warn(`Order ${order.id} cancelled and queued for refund — insufficient stock (payment intent ${paymentIntentId})`);
            return { result: "cancelled_insufficient_stock" as const, orderId: order.id };
        }

        await transitionOrder(order.id, OrderStatuses.Paid, { type: "system" }, {
            transaction: t,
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

        if (order.discountCodeId) {
            await DiscountCode.update({ used: true, orderId: order.id }, { where: { id: order.discountCodeId }, transaction: t });
        }

        await enqueue("email.order_confirmation", { orderId: order.id }, { dedupeKey: `email-order-${order.id}-confirmation`, transaction: t });
        console.log(`Order ${order.id} fulfilled for user ${order.userId} via ${source} — payment intent ${paymentIntentId}`);
        return { result: "fulfilled" as const, orderId: order.id };
    });
}
