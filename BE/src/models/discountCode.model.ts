import { DataTypes, Model, Optional } from "sequelize";
import sequelize from "../config/database";
import type { DiscountType } from "./promotion.model";

// The string a customer types. Belongs to a Promotion (models/promotion.model.ts):
//   shared code   -> userId NULL, no snapshot: terms come from the promotion
//   personal code -> userId set, money terms snapshotted at issue (discountType, percentBp, ...)
//                    and expirationDate = issue + promotion.validityDays
// `used` / `orderId` are legacy (one use per code). Usage is recorded in DiscountRedemptions;
// the two columns are kept in sync until they are dropped (MIGRATIONS-PLAN.md 5.3).
// `discountPercentage` is kept in sync for percent codes (read by the admin order drawer).
interface DiscountCodeAttributes {
    id: number;
    code: string;
    promotionId: number | null; // always set by the app; nullable only until migrations (see PROMOTIONS-PLAN.md)
    userId: number | null;
    discountPercentage: number | null;
    expirationDate: Date | null;
    used: boolean;
    orderId: number | null;
    // Snapshot of the promotion's money terms (personal codes only; NULL = use the promotion's)
    discountType: DiscountType | null;
    percentBp: number | null;
    amountOffCents: number | null;
    maxDiscountCents: number | null;
    minSubtotalCents: number | null;
    minItems: number | null;
}

export type DiscountCodeCreationAttributes = Optional<
    DiscountCodeAttributes,
    | "id"
    | "promotionId"
    | "userId"
    | "discountPercentage"
    | "expirationDate"
    | "used"
    | "orderId"
    | "discountType"
    | "percentBp"
    | "amountOffCents"
    | "maxDiscountCents"
    | "minSubtotalCents"
    | "minItems"
>;

export class DiscountCode extends Model<DiscountCodeAttributes, DiscountCodeCreationAttributes> implements DiscountCodeAttributes {
    public id!: number;
    public code!: string;
    public promotionId!: number | null;
    public userId!: number | null;
    public discountPercentage!: number | null;
    public expirationDate!: Date | null;
    public used!: boolean;
    public orderId!: number | null;
    public discountType!: DiscountType | null;
    public percentBp!: number | null;
    public amountOffCents!: number | null;
    public maxDiscountCents!: number | null;
    public minSubtotalCents!: number | null;
    public minItems!: number | null;

    public readonly createdAt!: Date;
    public readonly updatedAt!: Date;
}

DiscountCode.init(
    {
        id: {
            type: DataTypes.INTEGER.UNSIGNED,
            allowNull: false,
            autoIncrement: true,
            primaryKey: true,
        },
        code: {
            type: DataTypes.STRING,
            allowNull: false,
        },
        promotionId: {
            type: DataTypes.INTEGER.UNSIGNED,
            allowNull: true,
        },
        userId: {
            type: DataTypes.INTEGER.UNSIGNED,
            allowNull: true,
        },
        discountPercentage: {
            type: DataTypes.DECIMAL(5, 2),
            allowNull: true,
        },
        expirationDate: {
            type: DataTypes.DATE,
            allowNull: true,
        },
        used: {
            type: DataTypes.BOOLEAN,
            allowNull: false,
            defaultValue: false,
        },
        orderId: {
            type: DataTypes.INTEGER.UNSIGNED,
            allowNull: true,
            defaultValue: null,
        },
        discountType: { type: DataTypes.STRING(16), allowNull: true },
        percentBp: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
        amountOffCents: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
        maxDiscountCents: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
        minSubtotalCents: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
        minItems: { type: DataTypes.SMALLINT.UNSIGNED, allowNull: true },
    },
    {
        sequelize,
        tableName: "DiscountCodes",
        modelName: "DiscountCode",
        // Named index instead of column-level `unique: true`: sync({ alter: true }) re-applies
        // column-level UNIQUE on every boot and MySQL adds another index each time
        // (code_2, code_3, ...). Named indexes are matched by name and created only once.
        // The name matches the index that already exists in deployed databases.
        // Codes are stored uppercase (the app normalises input), so this is case-insensitive in practice.
        indexes: [
            { name: "code", unique: true, fields: ["code"] },
            { name: "ix_discount_codes_promotion_user", fields: ["promotionId", "userId"] },
        ],
    }
);
