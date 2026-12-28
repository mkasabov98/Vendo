import { DataTypes, Model, Optional } from "sequelize";
import sequelize from "../config/database";
import type { ProductOptionValue } from "./productOptionValue.model";

// An option of a product the customer chooses from, e.g. "Size" or "Color" (PRODUCT-VARIANTS-PLAN-PART1.md).
export const OPTION_DISPLAY_TYPES = ["buttons", "swatch", "dropdown"] as const;
export type OptionDisplayType = (typeof OPTION_DISPLAY_TYPES)[number];

interface ProductOptionAttributes {
    id: number;
    productId: number;
    name: string;
    displayType: OptionDisplayType;
    position: number;
    // Removed by the admin while an archived variant still uses one of its values: kept, never shown
    archivedAt: Date | null;
}

type ProductOptionCreationAttributes = Optional<ProductOptionAttributes, "id" | "displayType" | "position" | "archivedAt">;

export class ProductOption extends Model<ProductOptionAttributes, ProductOptionCreationAttributes> implements ProductOptionAttributes {
    public id!: number;
    public productId!: number;
    public name!: string;
    public displayType!: OptionDisplayType;
    public position!: number;
    public archivedAt!: Date | null;

    public values?: ProductOptionValue[];

    public readonly createdAt!: Date;
    public readonly updatedAt!: Date;
}

ProductOption.init(
    {
        id: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true, allowNull: false, autoIncrement: true },
        productId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
        name: { type: DataTypes.STRING(50), allowNull: false },
        displayType: { type: DataTypes.ENUM(...OPTION_DISPLAY_TYPES), allowNull: false, defaultValue: "buttons" },
        position: { type: DataTypes.TINYINT.UNSIGNED, allowNull: false, defaultValue: 0 },
        archivedAt: { type: DataTypes.DATE, allowNull: true, defaultValue: null },
    },
    {
        sequelize,
        tableName: "ProductOptions",
        modelName: "ProductOption",
        // Named indexes only (see category.model.ts for why not column-level unique)
        indexes: [{ name: "idx_option_product_name", unique: true, fields: ["productId", "name"] }],
    },
);
