import { NextFunction, Response } from "express";
import { AuthRequest } from "../../middlewares/authenticate.middleware";
import { User } from "../../models/user.model";
import { Cart } from "../../models/cart.model";
import { Order } from "../../models/order.model";
import { OrderProduct } from "../../models/orderProduct.model";
import { decideApply, formatUsd, isCartReason, reasonMessage } from "../../services/promotions/discountEngine";
import { evaluateCode, findCode } from "../../services/promotions/promotion.service";
import { loadCartView } from "../../services/cartView.service";
import { normalizeCode } from "../../services/promotions/codes";
import { BadRequestError, NotFoundError } from "../../errors/AppError";
import { addLine, addReportMessage, addVariantsToCart, removeLine, setLineQuantity } from "../../services/cartLines.service";

// ── Cart lines (PRODUCT-VARIANTS-PLAN-PART1.md Phase 4) ─────────────────────────────────────────

// POST /app/cart/lines  { variantId, quantity }: adds to the variant's line (creates it if missing)
export const addCartLine = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
        res.status(200).json(await addLine(req.user.id, req.body.variantId, req.body.quantity));
    } catch (error) {
        next(error);
    }
};

// PATCH /app/cart/lines/:lineId  { quantity }: 0 removes the line
export const updateCartLine = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
        res.status(200).json(await setLineQuantity(req.user.id, Number(req.params.lineId), req.body.quantity));
    } catch (error) {
        next(error);
    }
};

// DELETE /app/cart/lines/:lineId
export const deleteCartLine = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
        await removeLine(req.user.id, Number(req.params.lineId));
        res.status(200).json({ message: "Item removed from cart" });
    } catch (error) {
        next(error);
    }
};

// POST /app/cart/merge  [{ variantId, quantity }]
// Merges the guest cart (kept in the browser) into the customer's cart after login. The report says
// what was added, reduced to the stock or skipped, so the UI can tell the customer.
export const mergeGuestCart = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
        const report = await addVariantsToCart(req.user.id, req.body);
        res.status(200).json({ message: addReportMessage(report, "your saved cart"), ...report });
    } catch (error) {
        next(error);
    }
};

// POST /app/cart/reorder/:orderId: puts the items of one of the customer's orders back in the cart
// (the same variants; archived, unavailable or sold-out ones are skipped and reported).
export const reorder = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
        const order = await Order.findOne({ where: { id: Number(req.params.orderId), userId: req.user.id }, attributes: ["id"] });
        if (!order) throw new NotFoundError("Order not found");
        const lines = await OrderProduct.findAll({ where: { orderId: order.id }, attributes: ["variantId", "quantity"] });
        const report = await addVariantsToCart(
            req.user.id,
            lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity })),
        );
        res.status(200).json({ message: addReportMessage(report, `order #${order.id}`), ...report });
    } catch (error) {
        next(error);
    }
};

// GET app/cart
export const getAllProductsInCart = async (req: AuthRequest, res: Response, next: NextFunction) => {
    const userId = req.user.id;
    try {
        const user = await User.findByPk(userId);
        if (!user) {
            throw { status: 404, message: "There is no user associated with that userId" };
        }
        const { items, discount, totals } = await loadCartView(userId);
        // totalPrice (= subtotal) kept for backwards compatibility
        res.status(200).json({ items, totalPrice: totals.subtotal, discount, totals });
    } catch (error) {
        next(error);
    }
};

// POST /app/cart/discount   (POST /app/cart/validate-discount is an alias for the pre-promotions frontend)
// One code per order: the code that saves more on the current cart wins (PROMOTIONS-PLAN.md 2.4).
export const applyDiscountCode = async (req: AuthRequest, res: Response, next: NextFunction) => {
    const userId = req.user.id;
    try {
        const view = await loadCartView(userId);
        const candidateCode = await findCode(req.body.code);
        const candidate = candidateCode
            ? await evaluateCode(candidateCode, userId, view.items, { ignoreOwnPending: true })
            : null;

        if (!candidate || (candidate.evaluation.eligible === false && !isCartReason(candidate.evaluation.reason))) {
            const reason = candidate && candidate.evaluation.eligible === false ? candidate.evaluation.reason : "NOT_FOUND";
            const data = candidate && candidate.evaluation.eligible === false ? candidate.evaluation.data : undefined;
            throw new BadRequestError(reasonMessage(candidateCode?.code ?? normalizeCode(req.body.code), reason, data), { reason });
        }

        const current = view.evaluated;
        const sameCode = current && current.code.id === candidate.code.id;
        const decision = sameCode ? "keep" : decideApply(current?.evaluation ?? null, candidate.evaluation);

        let message: string;
        if (decision === "replace") {
            await Cart.update({ discountCodeId: candidate.code.id }, { where: { id: view.cart.id } });
            message =
                candidate.evaluation.eligible === false
                    ? reasonMessage(candidate.code.code, candidate.evaluation.reason, candidate.evaluation.data)
                    : current?.evaluation.eligible
                      ? `${candidate.code.code} saves you ${formatUsd(candidate.evaluation.discountCents)}, more than ${current.code.code}. We applied ${candidate.code.code}.`
                      : `${candidate.code.code} applied: you save ${formatUsd(candidate.evaluation.discountCents)}.`;
        } else if (sameCode) {
            message = `${candidate.code.code} is already applied.`;
        } else {
            // keep: the current code saves at least as much (or the new one does not apply yet)
            const savesNow = current.evaluation.eligible ? current.evaluation.discountCents : 0;
            message =
                candidate.evaluation.eligible === false
                    ? `${current.code.code} stays applied. ${reasonMessage(candidate.code.code, candidate.evaluation.reason, candidate.evaluation.data)}`
                    : `Your current code ${current.code.code} already saves you more (${formatUsd(savesNow)} vs ${formatUsd(candidate.evaluation.discountCents)}).`;
        }

        const updated = decision === "replace" ? await loadCartView(userId) : view;
        const d = updated.discount;
        res.status(200).json({
            decision: sameCode ? "already_applied" : decision,
            message,
            discount: d,
            totals: updated.totals,
            // pre-promotions frontend reads these three
            valid: !!d?.applied,
            code: d?.code ?? null,
            discountPercentage: d?.percentage ?? null,
        });
    } catch (error) {
        next(error);
    }
};

// DELETE /app/cart/discount
export const removeDiscountCode = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
        await Cart.update({ discountCodeId: null }, { where: { userId: req.user.id } });

        res.status(200).json({ message: "Discount code removed" });
    } catch (error) {
        next(error);
    }
};
