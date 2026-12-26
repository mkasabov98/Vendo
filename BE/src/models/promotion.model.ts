import { DataTypes, Model, Optional } from "sequelize";
import sequelize from "../config/database";

// A promotion is the rule an admin manages ("Christmas: $20 off orders of $100+"). The strings
// customers type are DiscountCodes that belong to it:
//   shared   = one code for everyone (DiscountCode.userId = NULL), terms read from the promotion
//   personal = one code per customer (e.g. the welcome offer). The money terms are copied onto
//              each code when it is issued, so editing the promotion only affects codes issued
//              afterwards (codes already sent keep what they promised).
// Live rules (paused/archived, dates, limits, first order, audience) always come from here.
// Status (draft/scheduled/active/...) is derived, never stored: services/promotions.
// See PROMOTIONS-PLAN.md.
export type PromotionCodeKind = "shared" | "personal";
export type DiscountType = "percent" | "fixed";
export type PromotionAudience = "all" | "new" | "inactive" | "top_spenders";

export const SYSTEM_PROMOTION_WELCOME = "welcome";

interface PromotionAttributes {
    id: number;
    systemKey: string | null;
    name: string;
    description: string;
    codeKind: PromotionCodeKind;
    codePrefix: string | null;
    discountType: DiscountType;
    percentBp: number | null; // basis points: 1000 = 10%
    amountOffCents: number | null;
    maxDiscountCents: number | null; // cap for percent discounts
    minSubtotalCents: number | null; // required for fixed discounts
    minItems: number | null; // units (sum of quantities) of active cart lines
    firstOrderOnly: boolean;
    audience: PromotionAudience;
    audienceDays: number | null; // new: registered <= N days ago; inactive: last completed order > N days ago
    audienceMinSpentCents: number | null; // top_spenders: lifetime completed spend >= X
    totalLimit: number | null; // NULL = unlimited
    perCustomerLimit: number;
    startsAt: Date | null; // NULL = as soon as published
    endsAt: Date | null; // NULL = no end
    validityDays: number | null; // personal codes: expire N days after issue
    showInMyDiscounts: boolean; // shared codes: list in every eligible customer's "My discounts"
    publishedAt: Date | null; // NULL = draft
    isPaused: boolean;
    archivedAt: Date | null;
    createdBy: number | null;
    updatedBy: number | null;
}

export type PromotionCreationAttributes = Optional<
    PromotionAttributes,
    | "id"
    | "systemKey"
    | "codePrefix"
    | "percentBp"
    | "amountOffCents"
    | "maxDiscountCents"
    | "minSubtotalCents"
    | "minItems"
    | "firstOrderOnly"
    | "audience"
    | "audienceDays"
    | "audienceMinSpentCents"
    | "totalLimit"
    | "perCustomerLimit"
    | "startsAt"
    | "endsAt"
    | "validityDays"
    | "showInMyDiscounts"
    | "publishedAt"
    | "isPaused"
    | "archivedAt"
    | "createdBy"
    | "updatedBy"
>;

export class Promotion extends Model<PromotionAttributes, PromotionCreationAttributes> implements PromotionAttributes {
    public id!: number;
    public systemKey!: string | null;
    public name!: string;
    public description!: string;
    public codeKind!: PromotionCodeKind;
    public codePrefix!: string | null;
    public discountType!: DiscountType;
    public percentBp!: number | null;
    public amountOffCents!: number | null;
    public maxDiscountCents!: number | null;
    public minSubtotalCents!: number | null;
    public minItems!: number | null;
    public firstOrderOnly!: boolean;
    public audience!: PromotionAudience;
    public audienceDays!: number | null;
    public audienceMinSpentCents!: number | null;
    public totalLimit!: number | null;
    public perCustomerLimit!: number;
    public startsAt!: Date | null;
    public endsAt!: Date | null;
    public validityDays!: number | null;
    public showInMyDiscounts!: boolean;
    public publishedAt!: Date | null;
    public isPaused!: boolean;
    public archivedAt!: Date | null;
    public createdBy!: number | null;
    public updatedBy!: number | null;

    public readonly createdAt!: Date;
    public readonly updatedAt!: Date;
}

const uint = (allowNull = true) => ({ type: DataTypes.INTEGER.UNSIGNED, allowNull });

Promotion.init(
    {
        id: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true, autoIncrement: true, allowNull: false },
        systemKey: { type: DataTypes.STRING(32), allowNull: true },
        name: { type: DataTypes.STRING(120), allowNull: false },
        description: { type: DataTypes.STRING(255), allowNull: false },
        codeKind: { type: DataTypes.STRING(16), allowNull: false },
        codePrefix: { type: DataTypes.STRING(20), allowNull: true },
        discountType: { type: DataTypes.STRING(16), allowNull: false },
        percentBp: uint(),
        amountOffCents: uint(),
        maxDiscountCents: uint(),
        minSubtotalCents: uint(),
        minItems: { type: DataTypes.SMALLINT.UNSIGNED, allowNull: true },
        firstOrderOnly: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
        audience: { type: DataTypes.STRING(16), allowNull: false, defaultValue: "all" },
        audienceDays: { type: DataTypes.SMALLINT.UNSIGNED, allowNull: true },
        audienceMinSpentCents: uint(),
        totalLimit: uint(),
        perCustomerLimit: { type: DataTypes.SMALLINT.UNSIGNED, allowNull: false, defaultValue: 1 },
        startsAt: { type: DataTypes.DATE, allowNull: true },
        endsAt: { type: DataTypes.DATE, allowNull: true },
        validityDays: { type: DataTypes.SMALLINT.UNSIGNED, allowNull: true },
        showInMyDiscounts: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
        publishedAt: { type: DataTypes.DATE, allowNull: true },
        isPaused: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
        archivedAt: { type: DataTypes.DATE, allowNull: true },
        createdBy: uint(),
        updatedBy: uint(),
    },
    {
        sequelize,
        tableName: "Promotions",
        modelName: "Promotion",
        indexes: [{ name: "ux_promotions_system_key", unique: true, fields: ["systemKey"] }],
    },
);
