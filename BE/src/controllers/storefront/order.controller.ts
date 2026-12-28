import { NextFunction, Request, Response } from "express";
import { AuthRequest } from "../../middlewares/authenticate.middleware";
import { Cart } from "../../models/cart.model";
import { CartProduct } from "../../models/cartProduct.model";
import { Order } from "../../models/order.model";
import { OrderStatuses } from "../../enums/order-enums.enum";
import sequelize from "../../config/database";
import { OrderProduct } from "../../models/orderProduct.model";
import { Address } from "../../models/address.model";
import stripe from "../../config/stripe";
import Stripe from "stripe";
import { computeCartTotals, fromCents } from "../../services/cartTotals.service";
import { reasonMessage } from "../../services/promotions/discountEngine";
import {
    DiscountUnavailableError,
    describeDiscount,
    evaluateCode,
    findCodeById,
    lockAndEvaluate,
    recordReservation,
} from "../../services/promotions/promotion.service";
import { ConflictError } from "../../errors/AppError";
import { Transaction } from "sequelize";
import { addLogContext } from "../../lib/logContext";
import { logger } from "../../lib/logger";
import { sanitizeError } from "../../lib/sanitize";
import { fulfilOrder, transitionOrder } from "../../services/orders.service";
import { loadVariantDetails } from "../../services/catalog/productView";

interface WebhookRequest extends Request {
    rawBody: Buffer;
}

const STRIPE_WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET || process.env.STRIPE_LOCAL_WEBHOOK_SECRET;
if (!STRIPE_WEBHOOK_SECRET) throw new Error("STRIPE_WEBHOOK_SECRET (or STRIPE_LOCAL_WEBHOOK_SECRET in dev) is not set — server cannot start without it");

export const handleStripeWebhook = async (req: WebhookRequest, res, next: NextFunction) => {
    const sig = req.headers["stripe-signature"] as string;
    let event: Stripe.Event;

    try {
        event = stripe.webhooks.constructEvent(req.body, sig, STRIPE_WEBHOOK_SECRET);
    } catch (error) {
        // Anyone can post here: log the reason only, never the body or the header.
        logger.warn({ event: "webhook.signature_invalid", reason: sanitizeError(error).message }, "Webhook signature is not valid");
        return res.sendStatus(400);
    }
    addLogContext({ stripeEventId: event.id });
    logger.info({ event: "webhook.received", type: event.type, paymentIntentId: paymentIntentIdOf(event) }, "Stripe event received");

    if (event.type === "payment_intent.succeeded") {
        const paymentIntent = event.data.object as Stripe.PaymentIntent;
        try {
            // Shared with the reconciliation job (services/orders.service.ts)
            await fulfilOrder(paymentIntent.id, "webhook");
        } catch (error) {
            // Still answered with 200 below (unchanged behaviour; returning 500 so Stripe retries is Step 6)
            logger.error({ event: "payment.fulfil_failed", paymentIntentId: paymentIntent.id, source: "webhook", err: error }, "Fulfilment failed");
        }
    }

    if (event.type === "payment_intent.payment_failed" || event.type === "payment_intent.canceled") {
        const paymentIntent = event.data.object as Stripe.PaymentIntent;
        let orderId: number | undefined;
        try {
            const order = await Order.findOne({
                where: { stripePaymentIntentId: paymentIntent.id, status: OrderStatuses.Pending },
            });
            if (order) {
                orderId = order.id;
                await transitionOrder(order.id, OrderStatuses.Cancelled, { type: "system" }, { reason: event.type });
            }
        } catch (error) {
            const fields = { paymentIntentId: paymentIntent.id, orderId, reason: event.type };
            // Usual: a re-checkout cancels the old payment and order, and Stripe's "canceled" event races it.
            if (error instanceof ConflictError) logger.info({ event: "payment.cancel_skipped", ...fields }, "The order was settled meanwhile");
            else logger.error({ event: "payment.cancel_failed", ...fields, err: error }, "Could not cancel the order of a failed payment");
        }
    }

    return res.sendStatus(200);
};

function paymentIntentIdOf(event: Stripe.Event): string | undefined {
    const object = event.data?.object as { id?: unknown; payment_intent?: unknown } | undefined;
    const id = event.type.startsWith("payment_intent.") ? object?.id : object?.payment_intent;
    return typeof id === "string" ? id : undefined;
}

export const cancelOrder = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
        // Rules (customer, own order, Pending only), locking, discount release and history: see transitionOrder
        await transitionOrder(Number(req.params.orderId), OrderStatuses.Cancelled, { type: "customer", id: req.user.id }, { reason: "cancelled_by_customer" });
        res.status(200).json({ message: "Order cancelled" });
    } catch (error) {
        next(error);
    }
};

export const getUserOrders = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
        const orders = await Order.findAll({
            where: { userId: req.user.id },
            include: [
                {
                    model: OrderProduct,
                },
            ],
            order: [
                ["createdAt", "DESC"],
                [OrderProduct, "id", "ASC"],
            ],
        });

        const result = orders.map((order: any) => ({
            id: order.id,
            status: order.status,
            totalAmount: order.totalAmount,
            shippingAddress: order.shippingAddress,
            createdAt: order.createdAt,
            products:
                // The snapshot taken at checkout, not today's catalogue
                order.OrderProducts?.map((op: OrderProduct) => ({
                    productId: op.productId,
                    variantId: op.variantId,
                    name: op.productName,
                    variantLabel: op.variantLabel,
                    sku: op.sku,
                    imageUrl: op.imageUrl,
                    priceAtPurchase: op.priceAtPurchase,
                    quantity: op.quantity,
                })) ?? [],
        }));

        res.status(200).json(result);
    } catch (error) {
        next(error);
    }
};

export const createPaymentIntent = async (req: AuthRequest, res: Response, next: NextFunction) => {
    const user = req.user;
    const { addressId, expectedTotalCents } = req.body as { addressId: number; expectedTotalCents?: number };

    try {
        const userCart = await Cart.findOne({ where: { userId: user.id } });
        if (!userCart) throw { status: 400, message: "No cart found." };

        const address = await Address.findOne({ where: { id: addressId, userId: user.id } });
        if (!address) throw { status: 400, message: "No matching address" };

        const cartLines = await CartProduct.findAll({ where: { cartId: userCart.id }, order: [["id", "ASC"]] });
        if (cartLines.length === 0) throw { status: 400, message: "Cart is empty" };

        // Price, stock, availability and the order snapshots all come from the variant
        const details = await loadVariantDetails(cartLines.map((l) => l.variantId));
        const productsInCart = cartLines
            .filter((l) => details.has(l.variantId))
            .map((l) => ({ productId: l.productId, variantId: l.variantId, quantity: l.quantity, variant: details.get(l.variantId)! }));

        const errors: string[] = [];
        productsInCart.forEach(({ variant, quantity }) => {
            const name = variant.variantLabel ? `${variant.name} (${variant.variantLabel})` : variant.name;
            if (!variant.isActive) {
                errors.push(`"${name}" is no longer available. Please remove it from your cart before checking out.`);
            } else if (quantity > variant.stock) {
                errors.push(`Currently we do not have ${quantity} units of ${name} in stock. We have ${variant.stock} units in stock of that item.`);
            }
        });
        if (errors.length) {
            return res.status(400).json({ errors });
        }

        // This checkout replaces the customer's earlier unfinished ones (e.g. a declined card, then
        // "Pay" again), so their discount code is not held by an order that will never be paid.
        await supersedePendingOrders(user.id);

        const lines = productsInCart.map((x) => ({ price: x.variant.price, quantity: x.quantity, isActive: x.variant.isActive }));

        // Same evaluation and totals as GET /cart, so the charged amount equals the total the customer saw
        const code = userCart.discountCodeId ? await findCodeById(userCart.discountCodeId) : null;
        const pre = code ? await evaluateCode(code, user.id, lines) : null;
        const applies = pre?.evaluation.eligible === true;
        const totals = computeCartTotals(lines, applies ? pre.terms : null);

        if (expectedTotalCents !== undefined && expectedTotalCents !== totals.totalCents) {
            throw new ConflictError("Your order total has changed. Please review your cart before paying.", {
                code: "TOTAL_CHANGED",
                total: fromCents(totals.totalCents),
                discount: pre ? describeDiscount(pre) : null,
            });
        }
        if (expectedTotalCents === undefined && pre && pre.evaluation.eligible === false) {
            // Frontends from before promotions do not send the expected total: never drop their discount silently
            throw new ConflictError(reasonMessage(pre.code.code, pre.evaluation.reason, pre.evaluation.data), {
                code: "DISCOUNT_UNAVAILABLE",
                reason: pre.evaluation.reason,
            });
        }

        const paymentIntent = await stripe.paymentIntents.create({
            amount: totals.totalCents,
            currency: "usd",
            metadata: {
                userId: user.id,
                cartId: userCart.id,
            },
        });

        try {
            // READ COMMITTED + the promotion row lock as the first statement: see lockAndEvaluate
            const order = await sequelize.transaction({ isolationLevel: Transaction.ISOLATION_LEVELS.READ_COMMITTED }, async (t) => {
                // Re-check the code under the promotion lock: another checkout may have taken the
                // last use, or the promotion may have been paused, since the check above.
                const locked = applies ? await lockAndEvaluate(code.id, user.id, lines, t) : null;
                if (locked && locked.evaluation.discountCents !== totals.discountCents) {
                    throw new ConflictError("Your order total has changed. Please review your cart before paying.", { code: "TOTAL_CHANGED" });
                }

                const created = await Order.create(
                    {
                        userId: user.id,
                        status: OrderStatuses.Pending,
                        totalAmount: fromCents(totals.totalCents),
                        shippingCountry: address.country,
                        shippingCity: address.city,
                        shippingAddress: address.country + ", " + address.city + ", " + address.address,
                        stripePaymentIntentId: paymentIntent.id,
                        discountCodeId: locked ? code.id : null,
                        discountAmount: totals.discountCents > 0 ? fromCents(totals.discountCents) : null,
                    },
                    { transaction: t },
                );

                await OrderProduct.bulkCreate(
                    productsInCart.map(({ productId, variantId, quantity, variant }) => ({
                        orderId: created.id,
                        productId,
                        variantId,
                        quantity,
                        priceAtPurchase: variant.price,
                        // What was bought, as it was: history and profit do not change with the catalogue
                        productName: variant.name,
                        variantLabel: variant.variantLabel,
                        sku: variant.sku,
                        imageUrl: variant.imageUrl,
                        supplyPriceAtPurchase: variant.supplyPrice,
                    })),
                    { transaction: t },
                );

                if (locked) await recordReservation(locked, created.id, user.id, totals.discountCents, t);
                return created;
            });

            logger.info(
                { event: "checkout.intent_created", orderId: order.id, paymentIntentId: paymentIntent.id, totalCents: totals.totalCents },
                "Checkout started",
            );
            res.status(200).json({
                message: "Payment Intent Created",
                orderId: order.id,
                clientSecret: paymentIntent.client_secret,
            });
        } catch (error) {
            // Nothing was saved (the transaction rolled back, including the code reservation).
            // Cancel the orphaned payment intent so the user is never charged.
            try {
                await stripe.paymentIntents.cancel(paymentIntent.id);
            } catch (cancelError) {
                logger.error({ event: "payment.cancel_failed", paymentIntentId: paymentIntent.id, reason: "orphaned_payment_intent", err: cancelError }, "Could not cancel a payment that has no order");
            }
            if (error instanceof DiscountUnavailableError) {
                return next(
                    new ConflictError(error.message, {
                        code: "DISCOUNT_UNAVAILABLE",
                        reason: error.evaluation.reason,
                    }),
                );
            }
            next(error);
        }
    } catch (error) {
        next(error);
    }
};

// Cancels the customer's Pending orders that were never paid, with Stripe as the source of truth:
//   succeeded / processing -> leave it (the webhook or the reconciliation job fulfils it, and its
//                             discount code stays used)
//   anything else          -> cancel the PaymentIntent at Stripe, then the order (releases the code)
// Failures never block the new checkout: the reconciliation job settles whatever is left.
async function supersedePendingOrders(userId: number): Promise<void> {
    const pending = await Order.findAll({ where: { userId, status: OrderStatuses.Pending } });
    for (const order of pending) {
        try {
            const pi = await stripe.paymentIntents.retrieve(order.stripePaymentIntentId);
            if (pi.status === "succeeded" || pi.status === "processing") continue;
            if (pi.status !== "canceled") await stripe.paymentIntents.cancel(pi.id);
            await transitionOrder(order.id, OrderStatuses.Cancelled, { type: "system" }, { reason: "superseded_by_new_checkout" });
        } catch (err) {
            if (err instanceof ConflictError) continue; // settled meanwhile (e.g. the webhook arrived)
            logger.warn(
                { event: "payment.supersede_failed", orderId: order.id, paymentIntentId: order.stripePaymentIntentId, err },
                "Could not cancel an older checkout (the reconciliation job will)",
            );
        }
    }
}
