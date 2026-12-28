import { UniqueConstraintError } from "sequelize";
import sequelize from "../config/database";
import { Cart } from "../models/cart.model";
import { CartProduct } from "../models/cartProduct.model";
import { BadRequestError, NotFoundError } from "../errors/AppError";
import { loadVariantDetails, VariantDetails } from "./catalog/productView";

// Changes to the customer's cart. Lines are addressed by their own id (lineId); a line holds one variant.
// (When modifiers are added, adding the same variant with other modifiers will create another line.)

const displayName = (d: Pick<VariantDetails, "name" | "variantLabel">) => (d.variantLabel ? `${d.name} (${d.variantLabel})` : d.name);
const onlyAvailable = (d: VariantDetails) => new BadRequestError(`Only ${d.stock} unit(s) of ${displayName(d)} are available`);

async function userCart(userId: number): Promise<Cart> {
    const [cart] = await Cart.findOrCreate({ where: { userId } });
    return cart;
}

async function ownLine(userId: number, lineId: number): Promise<CartProduct> {
    const cart = await Cart.findOne({ where: { userId } });
    const line = cart ? await CartProduct.findOne({ where: { id: lineId, cartId: cart.id } }) : null;
    if (!line) throw new NotFoundError("This item is not in your cart");
    return line;
}

async function buyableVariant(variantId: number): Promise<VariantDetails> {
    const details = (await loadVariantDetails([variantId])).get(variantId);
    if (!details) throw new NotFoundError("This product does not exist");
    if (!details.isActive) throw new BadRequestError(`${displayName(details)} is no longer available`);
    return details;
}

// Adds `quantity` of a variant (to its existing line, if any). The result may not exceed the stock.
export async function addLine(userId: number, variantId: number, quantity: number, retried = false): Promise<{ lineId: number; variantId: number; quantity: number }> {
    const details = await buyableVariant(variantId);
    const cart = await userCart(userId);
    const line = await CartProduct.findOne({ where: { cartId: cart.id, variantId } });
    const newQuantity = (line?.quantity ?? 0) + quantity;
    if (newQuantity > details.stock) throw onlyAvailable(details);

    try {
        const saved = line
            ? await line.update({ quantity: newQuantity })
            : await CartProduct.create({ cartId: cart.id, productId: details.productId, variantId, quantity });
        return { lineId: saved.id, variantId, quantity: saved.quantity };
    } catch (error) {
        // Two adds of a new variant at once (double click, two tabs): the second one adds to the first's line
        if (error instanceof UniqueConstraintError && !retried) return addLine(userId, variantId, quantity, true);
        throw error;
    }
}

// Sets a line's quantity; 0 removes it. Lowering the quantity of an unavailable item is allowed (only 0 was before).
export async function setLineQuantity(userId: number, lineId: number, quantity: number): Promise<{ lineId: number; quantity: number }> {
    const line = await ownLine(userId, lineId);
    if (quantity === 0) {
        await line.destroy();
        return { lineId, quantity: 0 };
    }
    if (quantity > line.quantity) {
        const details = await buyableVariant(line.variantId);
        if (quantity > details.stock) throw onlyAvailable(details);
    }
    await line.update({ quantity });
    return { lineId, quantity };
}

export async function removeLine(userId: number, lineId: number): Promise<void> {
    await (await ownLine(userId, lineId)).destroy();
}

// ── Adding many variants at once: guest cart merge after login, re-order ────────────────────────

export type AddSkipReason = "not_found" | "unavailable" | "out_of_stock";
export interface AddReport {
    merged: { variantId: number; productId: number; added: number }[];
    adjusted: { variantId: number; productId: number; requested: number; added: number }[];
    skipped: { variantId: number; productId: number | null; requested: number; reason: AddSkipReason }[];
}

// Each variant is handled on its own, so one stale or sold-out item never blocks the rest:
//   unknown variant                              -> skipped (not_found)
//   product, category or variant inactive/archived -> skipped (unavailable)
//   more than the stock allows                     -> added up to the stock (adjusted), or skipped (out_of_stock)
export async function addVariantsToCart(userId: number, items: { variantId: number; quantity: number }[]): Promise<AddReport> {
    const requested = new Map<number, number>(); // the same variant twice -> one line with the summed quantity
    for (const i of items) requested.set(i.variantId, (requested.get(i.variantId) ?? 0) + i.quantity);
    const ids = [...requested.keys()];

    const cart = await userCart(userId);
    const report: AddReport = { merged: [], adjusted: [], skipped: [] };
    if (ids.length === 0) return report;

    await sequelize.transaction(async (transaction) => {
        const details = await loadVariantDetails(ids, transaction);
        const existing = await CartProduct.findAll({ where: { cartId: cart.id, variantId: ids }, transaction, lock: transaction.LOCK.UPDATE });
        const lineByVariant = new Map(existing.map((l) => [l.variantId, l]));

        for (const [variantId, wanted] of requested) {
            const d = details.get(variantId);
            if (!d) {
                report.skipped.push({ variantId, productId: null, requested: wanted, reason: "not_found" });
                continue;
            }
            if (!d.isActive) {
                report.skipped.push({ variantId, productId: d.productId, requested: wanted, reason: "unavailable" });
                continue;
            }
            const line = lineByVariant.get(variantId);
            const inCart = line?.quantity ?? 0;
            const toAdd = Math.min(wanted, Math.max(0, d.stock - inCart));
            if (toAdd === 0) {
                report.skipped.push({ variantId, productId: d.productId, requested: wanted, reason: "out_of_stock" });
                continue;
            }

            if (line) await line.update({ quantity: inCart + toAdd }, { transaction });
            else await CartProduct.create({ cartId: cart.id, productId: d.productId, variantId, quantity: toAdd }, { transaction });

            if (toAdd < wanted) report.adjusted.push({ variantId, productId: d.productId, requested: wanted, added: toAdd });
            else report.merged.push({ variantId, productId: d.productId, added: toAdd });
        }
    });
    return report;
}

// "3 item(s) from your saved cart were added to your cart, 1 reduced to the available stock, 1 out of stock."
export function addReportMessage(r: AddReport, source: string): string {
    const added = r.merged.length + r.adjusted.length;
    const unavailable = r.skipped.filter((x) => x.reason !== "out_of_stock").length;
    const outOfStock = r.skipped.length - unavailable;
    if (added === 0 && r.skipped.length === 0) return "Your cart is up to date.";

    const parts = [added > 0 ? `${added} item(s) from ${source} were added to your cart` : `No items from ${source} could be added`];
    if (r.adjusted.length) parts.push(`${r.adjusted.length} reduced to the available stock`);
    if (outOfStock) parts.push(`${outOfStock} out of stock`);
    if (unavailable) parts.push(`${unavailable} no longer available`);
    return parts.join(", ") + ".";
}
