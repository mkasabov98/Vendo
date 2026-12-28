import { DataTypes, Model } from "sequelize";
import sequelize from "../config/database";
import type { ProductOptionValue } from "./productOptionValue.model";

// Which option values make up a variant: "Red / M" = (variant, Red) + (variant, M).
interface ProductVariantValueAttributes {
    variantId: number;
    optionValueId: number;
}

export class ProductVariantValue extends Model<ProductVariantValueAttributes> implements ProductVariantValueAttributes {
    public variantId!: number;
    public optionValueId!: number;

    public optionValue?: ProductOptionValue;
}

ProductVariantValue.init(
    {
        variantId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, primaryKey: true },
        optionValueId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, primaryKey: true },
    },
    {
        sequelize,
        tableName: "ProductVariantValues",
        modelName: "ProductVariantValue",
        timestamps: false,
        // Part 2 filters look variants up by value
        indexes: [{ name: "idx_pvv_value", fields: ["optionValueId"] }],
    },
);
