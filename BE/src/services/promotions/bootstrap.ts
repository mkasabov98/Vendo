import { QueryTypes, Transaction, UniqueConstraintError } from "sequelize";
import sequelize from "../../config/database";
import { logger } from "../../lib/logger";
import { OrderStatuses } from "../../enums/order-enums.enum";
import { Promotion, SYSTEM_PROMOTION_WELCOME } from "../../models/promotion.model";

// Runs on every boot (app.ts) and via `npm run promo:backfill`. Safe to run any number of times,
// also from two instances at once. See PROMOTIONS-PLAN.md (AD10).

// Same terms as the hard-coded welcome code it replaces (10%, 30 days, any order), so existing
// behaviour does not change. Admins can edit it afterwards; new terms apply to new codes only.
const WELCOME_DEFAULTS = {
    systemKey: SYSTEM_PROMOTION_WELCOME,
    name: "Welcome offer",
    description: "10% off your order",
    codeKind: "personal" as const,
    codePrefix: "WELCOME-",
    discountType: "percent" as const,
    percentBp: 1000,
    perCustomerLimit: 1,
    validityDays: 30,
    firstOrderOnly: false,
};

export async function ensureSystemPromotions(transaction?: Transaction): Promise<Promotion> {
    const existing = await Promotion.findOne({ where: { systemKey: SYSTEM_PROMOTION_WELCOME }, transaction });
    if (existing) return existing;
    try {
        return await Promotion.create({ ...WELCOME_DEFAULTS, publishedAt: new Date() }, { transaction });
    } catch (err) {
        // another instance created it at the same moment (unique systemKey)
        if (err instanceof UniqueConstraintError) {
            return (await Promotion.findOne({ where: { systemKey: SYSTEM_PROMOTION_WELCOME }, transaction }))!;
        }
        throw err;
    }
}

export interface BackfillReport {
    codesLinked: number;
    codesSnapshotted: number;
    redemptionsCreated: number;
}

// Brings data created before promotions existed into the new model:
//  1. every code without a promotion is a welcome code (the only kind that existed) -> link it
//  2. personal welcome codes get their terms snapshotted from their own discountPercentage
//  3. every order that used a code gets its usage row, with the status derived from the order:
//       Pending -> reserved; Paid/Shipped/Delivered -> consumed;
//       Cancelled -> consumed if the code was kept (cancelled after payment), otherwise released
export async function backfillPromotions(): Promise<BackfillReport> {
    return sequelize.transaction(async (t) => {
        const welcome = await ensureSystemPromotions(t);

        const [, linked] = await sequelize.query(
            "UPDATE DiscountCodes SET promotionId = :w WHERE promotionId IS NULL",
            { replacements: { w: welcome.id }, type: QueryTypes.UPDATE, transaction: t },
        );

        const [, snapshotted] = await sequelize.query(
            `UPDATE DiscountCodes
                SET discountType = 'percent', percentBp = ROUND(discountPercentage * 100)
              WHERE promotionId = :w AND userId IS NOT NULL AND discountType IS NULL AND discountPercentage IS NOT NULL`,
            { replacements: { w: welcome.id }, type: QueryTypes.UPDATE, transaction: t },
        );

        const [, inserted] = await sequelize.query(
            `INSERT INTO DiscountRedemptions (promotionId, discountCodeId, userId, orderId, status, discountCents, createdAt, updatedAt)
             SELECT dc.promotionId, dc.id, o.userId, o.id,
                    CASE
                        WHEN o.status = :pending THEN 'reserved'
                        WHEN o.status IN (:paid, :shipped, :delivered) THEN 'consumed'
                        WHEN dc.used = 1 AND dc.orderId = o.id THEN 'consumed'
                        ELSE 'released'
                    END,
                    ROUND(IFNULL(o.discountAmount, 0) * 100), o.createdAt, UTC_TIMESTAMP()
               FROM Orders o
               JOIN DiscountCodes dc ON dc.id = o.discountCodeId
               LEFT JOIN DiscountRedemptions r ON r.orderId = o.id
              WHERE r.id IS NULL AND dc.promotionId IS NOT NULL`,
            {
                replacements: {
                    pending: OrderStatuses.Pending,
                    paid: OrderStatuses.Paid,
                    shipped: OrderStatuses.Shipped,
                    delivered: OrderStatuses.Delivered,
                },
                type: QueryTypes.INSERT,
                transaction: t,
            },
        );

        return {
            codesLinked: Number(linked) || 0,
            codesSnapshotted: Number(snapshotted) || 0,
            redemptionsCreated: Number(inserted) || 0,
        };
    });
}

// Boot hook: never blocks startup, but a failure is logged loudly (registration and discounts
// need the Promotions tables; on a fresh deploy boot once with DB_SYNC=true).
export async function initPromotions(): Promise<void> {
    try {
        const report = await backfillPromotions();
        if (report.codesLinked || report.codesSnapshotted || report.redemptionsCreated) {
            logger.info({ event: "promotions.backfilled", ...report }, "Promotions backfill changed data");
        }
    } catch (err) {
        // Two instances booting at once may both try to insert the same usage row: the unique
        // index on orderId rejects the second, and the next boot finds nothing left to do.
        if (err instanceof UniqueConstraintError) {
            logger.warn({ event: "promotions.backfill_raced" }, "Promotions backfill raced with another instance, skipped");
            return;
        }
        logger.error({ event: "promotions.init_failed", err }, "Promotions could not start: discount codes will not work until this is fixed");
    }
}
