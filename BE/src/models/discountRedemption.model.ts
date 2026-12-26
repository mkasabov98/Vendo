import { DataTypes, Model, Optional } from "sequelize";
import sequelize from "../config/database";

// One row per order that used a discount code: the usage record for limits and stats.
//   reserved = order created (Pending), the use is held while the customer pays
//   consumed = order paid (kept even if the order is cancelled later, as before)
//   released = Pending order cancelled / abandoned: the use is given back
// Used count = reserved + consumed. See PROMOTIONS-PLAN.md (AD3, AD5).
export type RedemptionStatus = "reserved" | "consumed" | "released";

interface DiscountRedemptionAttributes {
    id: number;
    promotionId: number;
    discountCodeId: number;
    userId: number;
    orderId: number;
    status: RedemptionStatus;
    discountCents: number;
}

type DiscountRedemptionCreationAttributes = Optional<DiscountRedemptionAttributes, "id" | "status">;

export class DiscountRedemption
    extends Model<DiscountRedemptionAttributes, DiscountRedemptionCreationAttributes>
    implements DiscountRedemptionAttributes
{
    public id!: number;
    public promotionId!: number;
    public discountCodeId!: number;
    public userId!: number;
    public orderId!: number;
    public status!: RedemptionStatus;
    public discountCents!: number;

    public readonly createdAt!: Date;
    public readonly updatedAt!: Date;
}

DiscountRedemption.init(
    {
        id: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true, autoIncrement: true, allowNull: false },
        promotionId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
        discountCodeId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
        userId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
        orderId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
        status: { type: DataTypes.STRING(16), allowNull: false, defaultValue: "reserved" },
        discountCents: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
    },
    {
        sequelize,
        tableName: "DiscountRedemptions",
        modelName: "DiscountRedemption",
        indexes: [
            { name: "ux_redemptions_order", unique: true, fields: ["orderId"] },
            { name: "ix_redemptions_promotion_status", fields: ["promotionId", "status"] },
            { name: "ix_redemptions_promotion_user_status", fields: ["promotionId", "userId", "status"] },
        ],
    },
);
