import { DataTypes, Model, Optional } from "sequelize";
import sequelize from "../config/database";
import type { Product } from "./product.model";
import type { ProductVariantValue } from "./productVariantValue.model";

// A sellable item: one combination of option values (e.g. "Red / M"), with its own stock and price.
// Every product has at least one variant; a product without options has one default variant
// (optionKey "", no values). See PRODUCT-VARIANTS-PLAN-PART1.md.
//
// Stock and prices are written ONLY by services/catalog (the product aggregates depend on them).
interface ProductVariantAttributes {
    id: number;
    productId: number;
    sku: string | null;
    supplyPrice: number | null; // null = the product's supplyPrice
    margin: number | null; // null = the product's margin
    finalPrice: number; // always stored, computed by services/catalog/pricing.ts
    stock: number;
    imageUrl: string | null; // null = the image of a value (colour), else the product's
    isActive: boolean;
    isDefault: boolean;
    optionKey: string; // variantOptionKey(value ids): unique per product, "" for the default variant
    position: number;
    archivedAt: Date | null; // removed by the admin but referenced by orders: kept, never sold
}

type ProductVariantCreationAttributes = Optional<
    ProductVariantAttributes,
    "id" | "sku" | "supplyPrice" | "margin" | "stock" | "imageUrl" | "isActive" | "isDefault" | "optionKey" | "position" | "archivedAt"
>;

export class ProductVariant extends Model<ProductVariantAttributes, ProductVariantCreationAttributes> implements ProductVariantAttributes {
    public id!: number;
    public productId!: number;
    public sku!: string | null;
    public supplyPrice!: number | null;
    public margin!: number | null;
    public finalPrice!: number;
    public stock!: number;
    public imageUrl!: string | null;
    public isActive!: boolean;
    public isDefault!: boolean;
    public optionKey!: string;
    public position!: number;
    public archivedAt!: Date | null;

    public Product?: Product;
    public variantValues?: ProductVariantValue[];

    public readonly createdAt!: Date;
    public readonly updatedAt!: Date;
}

ProductVariant.init(
    {
        id: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true, allowNull: false, autoIncrement: true },
        productId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
        sku: { type: DataTypes.STRING(64), allowNull: true, defaultValue: null },
        supplyPrice: { type: DataTypes.DECIMAL(10, 2), allowNull: true, defaultValue: null },
        margin: { type: DataTypes.DECIMAL(5, 2), allowNull: true, defaultValue: null },
        finalPrice: { type: DataTypes.DECIMAL(10, 2), allowNull: false },
        stock: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
        imageUrl: { type: DataTypes.TEXT, allowNull: true, defaultValue: null },
        isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
        isDefault: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
        optionKey: { type: DataTypes.STRING(100), allowNull: false, defaultValue: "" },
        position: { type: DataTypes.SMALLINT.UNSIGNED, allowNull: false, defaultValue: 0 },
        archivedAt: { type: DataTypes.DATE, allowNull: true, defaultValue: null },
    },
    {
        sequelize,
        tableName: "ProductVariants",
        modelName: "ProductVariant",
        indexes: [
            // One variant per combination (archived ones included: re-adding a combination un-archives it)
            { name: "idx_variant_product_key", unique: true, fields: ["productId", "optionKey"] },
            { name: "idx_variant_sku", unique: true, fields: ["sku"] }, // many NULLs allowed
            { name: "idx_variant_product_active", fields: ["productId", "isActive", "archivedAt"] },
        ],
    },
);
