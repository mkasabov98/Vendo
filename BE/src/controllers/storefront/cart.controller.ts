import { NextFunction, Response } from "express";
import { AuthRequest } from "../../middlewares/authenticate.middleware";
import { User } from "../../models/user.model";
import { Cart } from "../../models/cart.model";
import { CartProduct } from "../../models/cartProduct.model";
import { Product } from "../../models/product.model";
import sequelize from "../../config/database";
import { ProductCategory } from "../../models/category.model";
import { decideApply, formatUsd, isCartReason, reasonMessage } from "../../services/promotions/discountEngine";
import { evaluateCode, findCode } from "../../services/promotions/promotion.service";
import { loadCartView } from "../../services/cartView.service";
import { normalizeCode } from "../../services/promotions/codes";
import { BadRequestError } from "../../errors/AppError";

// PATCH app/cart/updateProduct
export const updateCartProduct = async (req: AuthRequest, res: Response, next: NextFunction) => {
    const product: { productId: number; quantity: number; increment?: boolean } = req.body;
    const userId = req.user.id;

    try {
        const existingProduct = await Product.findByPk(product.productId);
        if (!existingProduct) throw { status: 404, message: "Product with that Id does not exist" };
        if (!existingProduct.isActive && product.quantity > 0) throw { status: 400, message: "This product is no longer available" };

        const [userCart] = await Cart.findOrCreate({ where: { userId: userId } });

        const userCartId = userCart.get().id;
        const cartProduct = await CartProduct.findOne({
            where: {
                productId: product.productId,
                cartId: userCartId,
            },
        });

        if (product.quantity === 0) {
            if (!cartProduct) {
                throw { status: 404, message: "Product is not found in your cart" };
            } else {
                await cartProduct.destroy();
                return res.status(200).json({ message: "Item removed from cart" });
            }
        }

        if (!cartProduct) {
            if (product.quantity > existingProduct.stock) {
                throw { status: 400, message: `Only ${existingProduct.stock} unit(s) of this item are available` };
            }
            const newProductInCart = await CartProduct.create({ cartId: userCartId, productId: product.productId, quantity: product.quantity });
            return res.status(200).json(newProductInCart.get());
        }

        const newQuantity = product.increment ? cartProduct.quantity + product.quantity : product.quantity;
        if (newQuantity > existingProduct.stock) {
            throw { status: 400, message: `Only ${existingProduct.stock} unit(s) of this item are available` };
        }
        cartProduct.quantity = newQuantity;
        await cartProduct.save();
        await cartProduct.reload();
        res.status(200).json({ productId: cartProduct.productId, quantity: cartProduct.quantity });
    } catch (error) {
        next(error);
    }
};

type MergeSkipReason = "not_found" | "unavailable" | "out_of_stock";
interface MergeReport {
    merged: { productId: number; added: number }[];
    adjusted: { productId: number; requested: number; added: number }[];
    skipped: { productId: number; requested: number; reason: MergeSkipReason }[];
}

function mergeMessage(r: MergeReport): string {
    const added = r.merged.length + r.adjusted.length;
    const unavailable = r.skipped.filter((x) => x.reason !== "out_of_stock").length;
    const outOfStock = r.skipped.length - unavailable;
    if (added === 0 && r.skipped.length === 0) return "Your cart is up to date.";

    const parts = [added > 0 ? `${added} item(s) from your saved cart were added to your cart` : "No items from your saved cart could be added"];
    if (r.adjusted.length) parts.push(`${r.adjusted.length} reduced to the available stock`);
    if (outOfStock) parts.push(`${outOfStock} out of stock`);
    if (unavailable) parts.push(`${unavailable} no longer available`);
    return parts.join(", ") + ".";
}

// PATCH app/cart/updateCart
// Merges the guest cart (localStorage) into the user's cart after login. Each item is handled on
// its own, so one stale/unavailable product no longer makes the whole merge fail:
//   - unknown product                    -> skipped (not_found)
//   - product or its category inactive    -> skipped (unavailable)
//   - more than the stock allows          -> added up to the stock (adjusted), or skipped (out_of_stock)
// The response reports what happened so the UI can tell the user.
export const bulkUpdateCart = async (req: AuthRequest, res: Response, next: NextFunction) => {
    const items: { productId: number; productQuantity: number }[] = req.body; // validated by bulkUpdateCartSchema

    try {
        // Same productId twice in the guest cart -> one line with the summed quantity
        const requested = new Map<number, number>();
        for (const i of items) requested.set(i.productId, (requested.get(i.productId) ?? 0) + i.productQuantity);
        const ids = [...requested.keys()];

        const [userCart] = await Cart.findOrCreate({ where: { userId: req.user.id } });
        const report: MergeReport = { merged: [], adjusted: [], skipped: [] };

        if (ids.length > 0) {
            await sequelize.transaction(async (transaction) => {
                const products = await Product.findAll({
                    where: { id: ids },
                    include: [{ model: ProductCategory, as: "ProductCategory", attributes: ["isActive"] }],
                    transaction,
                });
                const productById = new Map(products.map((p) => [p.id, p]));

                const existingLines = await CartProduct.findAll({
                    where: { cartId: userCart.id, productId: ids },
                    transaction,
                    lock: transaction.LOCK.UPDATE,
                });
                const lineByProductId = new Map(existingLines.map((l) => [l.productId, l]));

                for (const [productId, wanted] of requested) {
                    const product = productById.get(productId) as (Product & { ProductCategory?: ProductCategory }) | undefined;
                    if (!product) {
                        report.skipped.push({ productId, requested: wanted, reason: "not_found" });
                        continue;
                    }
                    if (!product.isActive || product.ProductCategory?.isActive === false) {
                        report.skipped.push({ productId, requested: wanted, reason: "unavailable" });
                        continue;
                    }

                    const line = lineByProductId.get(productId);
                    const inCart = line?.quantity ?? 0;
                    const toAdd = Math.min(wanted, Math.max(0, product.stock - inCart));
                    if (toAdd === 0) {
                        report.skipped.push({ productId, requested: wanted, reason: "out_of_stock" });
                        continue;
                    }

                    if (line) {
                        await line.update({ quantity: inCart + toAdd }, { transaction });
                    } else {
                        await CartProduct.create({ cartId: userCart.id, productId, quantity: toAdd }, { transaction });
                    }

                    if (toAdd < wanted) report.adjusted.push({ productId, requested: wanted, added: toAdd });
                    else report.merged.push({ productId, added: toAdd });
                }
            });
        }

        res.status(200).json({ message: mergeMessage(report), ...report });
    } catch (error) {
        next(error);
    }
};

// DELETE app/cart/deleteProduct/:productId
export const deleteProductFromCart = async (req: AuthRequest, res: Response, next: NextFunction) => {
    const productId = req.params.productId;
    const userId = req.user.id;

    try {
        const userCart = await Cart.findOne({ where: { userId: userId } });
        if (!userCart) throw { status: 404, message: "Cart not found" };

        const product = await CartProduct.findOne({ where: { productId: productId, cartId: userCart.id } });
        if (!product) {
            throw { status: 404, message: "The product does not exist in your cart" };
        }
        await product.destroy();
        res.status(200).json({ message: "Product has been removed from cart" });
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
