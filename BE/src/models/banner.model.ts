import { DataTypes, Model, Optional } from "sequelize";
import sequelize from "../config/database";

// Campaign banner shown on the storefront: hero on the home page, slim bar on the other pages
// (PROMOTIONS-PLAN.md 3.4 / Stage 7). Only one banner is shown at a time; which one is decided in
// services/banners.service.ts (enabled, inside its window, linked promotion live, latest start wins).
// Texts may contain placeholders ({code}, {value}, {minOrder}, {endsAt}, {description}) that are
// filled from the linked promotion, so the banner stays correct when the promotion changes.
export const BANNER_BACKGROUNDS = ["brand", "midnight", "christmas", "blackfriday", "spring", "summer", "autumn", "minimal"] as const;
export type BannerBackground = (typeof BANNER_BACKGROUNDS)[number];

interface BannerAttributes {
    id: number;
    name: string; // internal
    headline: string;
    subtext: string | null;
    backgroundKey: BannerBackground;
    promotionId: number | null; // shared promotions only
    ctaLabel: string | null;
    ctaCategoryId: number | null; // button → storefront filtered by this category
    showCountdown: boolean;
    startsAt: Date | null; // NULL = follow the linked promotion (or: immediately)
    endsAt: Date | null; // NULL = follow the linked promotion (or: no end)
    isEnabled: boolean;
    createdBy: number | null;
    updatedBy: number | null;
}

export type BannerCreationAttributes = Optional<
    BannerAttributes,
    "id" | "subtext" | "promotionId" | "ctaLabel" | "ctaCategoryId" | "showCountdown" | "startsAt" | "endsAt" | "isEnabled" | "createdBy" | "updatedBy"
>;

export class Banner extends Model<BannerAttributes, BannerCreationAttributes> implements BannerAttributes {
    public id!: number;
    public name!: string;
    public headline!: string;
    public subtext!: string | null;
    public backgroundKey!: BannerBackground;
    public promotionId!: number | null;
    public ctaLabel!: string | null;
    public ctaCategoryId!: number | null;
    public showCountdown!: boolean;
    public startsAt!: Date | null;
    public endsAt!: Date | null;
    public isEnabled!: boolean;
    public createdBy!: number | null;
    public updatedBy!: number | null;

    public readonly createdAt!: Date;
    public readonly updatedAt!: Date;
}

Banner.init(
    {
        id: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true, autoIncrement: true, allowNull: false },
        name: { type: DataTypes.STRING(120), allowNull: false },
        headline: { type: DataTypes.STRING(120), allowNull: false },
        subtext: { type: DataTypes.STRING(200), allowNull: true },
        backgroundKey: { type: DataTypes.STRING(32), allowNull: false, defaultValue: "brand" },
        promotionId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
        ctaLabel: { type: DataTypes.STRING(40), allowNull: true },
        ctaCategoryId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
        showCountdown: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
        startsAt: { type: DataTypes.DATE, allowNull: true },
        endsAt: { type: DataTypes.DATE, allowNull: true },
        isEnabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
        createdBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
        updatedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
    },
    {
        sequelize,
        tableName: "Banners",
        modelName: "Banner",
        indexes: [{ name: "ix_banners_enabled", fields: ["isEnabled"] }],
    },
);
