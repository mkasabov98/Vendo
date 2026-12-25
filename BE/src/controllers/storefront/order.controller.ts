import { NextFunction, Request, Response } from "express";
import { AuthRequest } from "../../middlewares/authenticate.middleware";
import { Cart } from "../../models/cart.model";
import { CartProduct } from "../../models/cartProduct.model";
import { Product } from "../../models/product.model";
import { Order } from "../../models/order.model";
import { OrderStatuses } from "../../enums/order-enums.enum";
import sequelize from "../../config/database";
import { OrderProduct } from "../../models/orderProduct.model";
import { Address } from "../../models/address.model";
import stripe from "../../config/stripe";
import Stripe from "stripe";
import { DiscountCode } from "../../models/discountCode.model";
import { computeCartTotals, fromCents } from "../../services/cartTotals.service";
import { fulfilOrder, transitionOrder } from "../../services/orders.service";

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
        console.log(`❌ Webhook signature verification failed:`, error);
        return res.sendStatus(400);
    }

    if (event.type === "payment_intent.succeeded") {
        const paymentIntent = event.data.object as Stripe.PaymentIntent;
        try {
            // Shared with the reconciliation job (services/orders.service.ts)
            await fulfilOrder(paymentIntent.id, "webhook");
        } catch (error) {
            // Still answered with 200 below (unchanged behaviour; returning 500 so Stripe retries is Step 6)
            console.error("Error during webhook fulfillment:", error);
        }
    }

    if (event.type === "payment_intent.payment_failed" || event.type === "payment_intent.canceled") {
        const paymentIntent = event.data.object as Stripe.PaymentIntent;
        try {
            const order = await Order.findOne({
                where: { stripePaymentIntentId: paymentIntent.id, status: OrderStatuses.Pending },
            });
            if (order) {
                await transitionOrder(order.id, OrderStatuses.Cancelled, { type: "system" }, { reason: event.type });
                console.log(`Order ${order.id} cancelled due to ${event.type} — payment intent ${paymentIntent.id}`);
            }
        } catch (error) {
            console.error(`Failed to cancel order for payment intent ${paymentIntent.id}`, error);
        }
    }

    return res.sendStatus(200);
};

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
                    include: [{ model: Product, attributes: ["name", "imageUrl"] }],
                },
            ],
            order: [["createdAt", "DESC"]],
        });

        const result = orders.map((order: any) => ({
            id: order.id,
            status: order.status,
            totalAmount: order.totalAmount,
            shippingAddress: order.shippingAddress,
            createdAt: order.createdAt,
            products:
                order.OrderProducts?.map((op: any) => ({
                    productId: op.productId,
                    name: op.Product?.name,
                    imageUrl: op.Product?.imageUrl,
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
    const addressId = req.body.addressId;

    try {
        const userCart = (await Cart.findOne({
            where: { userId: user.id },
            include: [{ model: DiscountCode, as: "CartDiscount" }],
        })) as Cart & { CartDiscount: DiscountCode | null };
        if (!userCart) throw { status: 400, message: "No cart found." };

        const address = await Address.findOne({ where: { id: addressId, userId: user.id } });
        if (!address) throw { status: 400, message: "No matching address" };

        const productsInCart = await CartProduct.findAll({
            where: { cartId: userCart.id },
            include: [
                {
                    model: Product,
                    as: "Product",
                    attributes: ["stock", "finalPrice", "name", "isActive"],
                },
            ],
        });

        if (productsInCart.length === 0) throw { status: 400, message: "Cart is empty" };

        const errors: string[] = [];
        productsInCart.forEach((x) => {
            if (!x.Product.isActive) {
                errors.push(`"${x.Product.name}" is no longer available. Please remove it from your cart before checking out.`);
            } else if (x.quantity > x.Product.stock) {
                errors.push(
                    `Currently we do not have ${x.quantity} units of ${x.Product.name} in stock. We have ${x.Product.stock} units in stock of that item.`,
                );
            }
        });
        if (errors.length) {
            return res.status(400).json({ errors });
        }

        const discountCode: DiscountCode | null = userCart.CartDiscount ?? null;

        if (discountCode) {
            if (new Date(discountCode.expirationDate) < new Date()) {
                await Cart.update({ discountCodeId: null }, { where: { id: userCart.id } });
                throw { status: 400, message: "Your discount code has expired and has been removed." };
            }
            // Atomic reservation: mark used=true only if it's still unused.
            // This prevents two concurrent checkouts from both applying the same code.
            const [reservedCount] = await DiscountCode.update(
                { used: true },
                { where: { id: discountCode.id, used: false } },
            );
            if (reservedCount === 0) {
                await Cart.update({ discountCodeId: null }, { where: { id: userCart.id } });
                throw { status: 400, message: "This discount code has already been used." };
            }
        }

        // Same function as GET /cart, so the charged amount equals the total the customer saw
        const totals = computeCartTotals(
            productsInCart.map((x) => ({ price: x.Product.finalPrice, quantity: x.quantity })),
            discountCode ? discountCode.discountPercentage : null,
        );
        const totalAmount = fromCents(totals.totalCents);
        const discountAmount = fromCents(totals.discountCents);
        const stripeAmount = totals.totalCents;

        const paymentIntent = await stripe.paymentIntents.create({
            amount: stripeAmount,
            currency: "usd",
            metadata: {
                userId: user.id,
                cartId: userCart.id,
            },
        });

        const transaction = await sequelize.transaction();
        try {
            const order = await Order.create(
                {
                    userId: user.id,
                    status: OrderStatuses.Pending,
                    totalAmount: totalAmount,
                    shippingCountry: address.country,
                    shippingCity: address.city,
                    shippingAddress: address.country + ", " + address.city + ", " + address.address,
                    stripePaymentIntentId: paymentIntent.id,
                    discountCodeId: discountCode?.id ?? null,
                    discountAmount: discountAmount > 0 ? discountAmount : null,
                },
                { transaction },
            );

            const orderProducts = productsInCart.map((x) => ({
                orderId: order.id,
                productId: x.productId,
                priceAtPurchase: x.Product.finalPrice,
                quantity: x.quantity,
            }));

            await OrderProduct.bulkCreate(orderProducts, { transaction });

            await transaction.commit();

            res.status(200).json({
                message: "Payment Intent Created",
                orderId: order.id,
                clientSecret: paymentIntent.client_secret,
            });
        } catch (error) {
            await transaction.rollback();
            // Release the discount code reservation so the user can retry
            if (discountCode) {
                await DiscountCode.update({ used: false }, { where: { id: discountCode.id } }).catch((e) =>
                    console.error(`Failed to release discount code ${discountCode!.id}`, e),
                );
            }
            // Cancel the orphaned payment intent so the user is never charged
            try {
                await stripe.paymentIntents.cancel(paymentIntent.id);
            } catch (cancelError) {
                console.error(`Failed to cancel orphaned payment intent ${paymentIntent.id}`, cancelError);
            }
            next(error);
        }
    } catch (error) {
        next(error);
    }
};
