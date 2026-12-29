import { Op, QueryTypes, Transaction } from "sequelize";
import sequelize from "../../config/database";
import { Product } from "../../models/product.model";

// Products.finalPrice / maxPrice / stock / hasOptions are aggregates of the product's variants and
// options. The listing, price sort, admin filters, dashboard and promotions read them, so they must
// always match the variants: call this in the SAME transaction after any change to a variant's stock,
// price, active or archived state, or to the product's options.
//
//   finalPrice = lowest price of the active, non-archived variants ("From $X"); unchanged if there is none
//   maxPrice   = highest such price
//   stock      = total stock of the active, non-archived variants
//   hasOptions = the product has at least one (non-archived) option
export async function recomputeProductAggregates(productIds: number[], transaction?: Transaction): Promise<void> {
    const ids = [...new Set(productIds)];
    if (ids.length === 0) return;

    // Plain UPDATE … JOIN: the same syntax on MySQL 8 and MariaDB
    await sequelize.query(
        `UPDATE Products p
           LEFT JOIN (SELECT v.productId,
                             MIN(v.finalPrice) AS minPrice,
                             MAX(v.finalPrice) AS maxPrice,
                             SUM(v.stock)      AS totalStock
                        FROM ProductVariants v
                       WHERE v.productId IN (:ids) AND v.isActive = 1 AND v.archivedAt IS NULL
                       GROUP BY v.productId) a ON a.productId = p.id
           LEFT JOIN (SELECT o.productId, COUNT(*) AS optionCount
                        FROM ProductOptions o
                       WHERE o.productId IN (:ids) AND o.archivedAt IS NULL
                       GROUP BY o.productId) o ON o.productId = p.id
            SET p.finalPrice = COALESCE(a.minPrice, p.finalPrice),
                p.maxPrice   = COALESCE(a.maxPrice, p.finalPrice),
                p.stock      = COALESCE(a.totalStock, 0),
                p.hasOptions = COALESCE(o.optionCount, 0) > 0
          WHERE p.id IN (:ids)`,
        { replacements: { ids }, type: QueryTypes.UPDATE, transaction },
    );
}

// "Active only with stock": an active product whose total stock (after recomputeProductAggregates) is 0
// becomes inactive, as when it sells out. Returns the products it deactivated. A variant with stock 0
// stays active ("Sold out"); products that get stock again are not reactivated (the admin decides).
// Used by checkout (takeStock) and the stock import (EXCEL-TEMPLATES-PLAN.md Phase 5).
export async function deactivateSoldOut(productIds: number[], transaction?: Transaction): Promise<{ id: number; name: string }[]> {
    const ids = [...new Set(productIds)];
    if (ids.length === 0) return [];
    const soldOut = await Product.findAll({
        where: { id: { [Op.in]: ids }, isActive: true, stock: 0 },
        attributes: ["id", "name"],
        order: [["id", "ASC"]],
        transaction,
    });
    if (soldOut.length > 0) {
        await Product.update({ isActive: false }, { where: { id: { [Op.in]: soldOut.map((p) => p.id) } }, transaction });
    }
    return soldOut.map((p) => ({ id: p.id, name: p.name }));
}
