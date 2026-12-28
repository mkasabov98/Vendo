import { Op, Transaction } from "sequelize";
import { Product } from "../../models/product.model";
import { ProductVariant } from "../../models/productVariant.model";
import { recomputeProductAggregates } from "./aggregates";

// The only place variant stock changes for orders (payment succeeded / order cancelled).
//
// Lock order, used by every writer of stock (fulfilment, restock, admin product save):
//   1. Products rows in id order, 2. ProductVariants rows in id order.
// The same order everywhere means two transactions never wait on each other in a cycle (deadlock).

export interface StockLine {
    productId: number;
    variantId: number;
    quantity: number;
}

export interface StockShortage {
    variantId: number;
    productId: number;
    wanted: number;
    available: number; // 0 when the variant no longer exists
}

// One entry per variant with the summed quantity: an order can contain the same variant twice, and
// checking each line on its own would let 2 + 2 pass against a stock of 3.
export function sumByVariant(lines: StockLine[]): StockLine[] {
    const byVariant = new Map<number, StockLine>();
    for (const line of lines) {
        const seen = byVariant.get(line.variantId);
        if (seen) seen.quantity += line.quantity;
        else byVariant.set(line.variantId, { ...line });
    }
    return [...byVariant.values()].sort((a, b) => a.variantId - b.variantId);
}

const uniqueSorted = (ids: number[]) => [...new Set(ids)].sort((a, b) => a - b);

// Locks the products, then the variants (see lock order above). Returns the locked variants by id.
export async function lockForStock(lines: StockLine[], transaction: Transaction): Promise<Map<number, ProductVariant>> {
    const productIds = uniqueSorted(lines.map((l) => l.productId));
    const variantIds = uniqueSorted(lines.map((l) => l.variantId));
    if (variantIds.length === 0) return new Map();

    await Product.findAll({ where: { id: productIds }, attributes: ["id"], order: [["id", "ASC"]], lock: transaction.LOCK.UPDATE, transaction });
    const variants = await ProductVariant.findAll({
        where: { id: variantIds },
        attributes: ["id", "productId", "stock"],
        order: [["id", "ASC"]],
        lock: transaction.LOCK.UPDATE,
        transaction,
    });
    return new Map(variants.map((v) => [v.id, v]));
}

// Takes the stock for a paid order. Either all lines are available and the stock is taken, or
// nothing changes and the shortages are returned (the caller cancels and refunds the order).
// A product whose total stock reaches 0 is deactivated (as before variants); a sold-out variant stays
// active and is shown as "Sold out".
export async function takeStock(lines: StockLine[], transaction: Transaction): Promise<{ ok: true } | { ok: false; shortages: StockShortage[] }> {
    const wanted = sumByVariant(lines);
    const variants = await lockForStock(wanted, transaction);

    const shortages: StockShortage[] = [];
    for (const line of wanted) {
        const variant = variants.get(line.variantId);
        const available = variant?.stock ?? 0;
        if (!variant || variant.productId !== line.productId || available < line.quantity) {
            shortages.push({ variantId: line.variantId, productId: line.productId, wanted: line.quantity, available });
        }
    }
    if (shortages.length > 0) return { ok: false, shortages };

    for (const line of wanted) {
        await ProductVariant.decrement("stock", { by: line.quantity, where: { id: line.variantId }, transaction });
    }
    const productIds = uniqueSorted(wanted.map((l) => l.productId));
    await recomputeProductAggregates(productIds, transaction);
    await Product.update({ isActive: false }, { where: { id: { [Op.in]: productIds }, stock: 0 }, transaction });
    return { ok: true };
}

// Gives the stock of a cancelled (paid) order back. Products deactivated because they sold out stay
// inactive: reactivating them is the admin's decision. Variants that no longer exist are skipped.
export async function returnStock(lines: StockLine[], transaction: Transaction): Promise<void> {
    const returned = sumByVariant(lines);
    const variants = await lockForStock(returned, transaction);

    for (const line of returned) {
        if (!variants.has(line.variantId)) continue;
        await ProductVariant.increment("stock", { by: line.quantity, where: { id: line.variantId }, transaction });
    }
    await recomputeProductAggregates(
        returned.map((l) => l.productId),
        transaction,
    );
}
