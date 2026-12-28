import { DataTypes, Model, Optional } from "sequelize";
import sequelize from "../config/database";
import type { ProductOption } from "./productOption.model";

// A value of an option, e.g. "M" of "Size" or "Red" of "Color".
// swatchHex: colour shown by "swatch" options. imageUrl: image of this value (typically per colour),
// used for every variant with this value unless the variant has its own image.
// archivedAt: the value was removed by the admin but an (archived) variant still uses it.
interface ProductOptionValueAttributes {
    id: number;
    optionId: number;
    value: string;
    position: number;
    swatchHex: string | null;
    imageUrl: string | null;
    archivedAt: Date | null;
}

type ProductOptionValueCreationAttributes = Optional<ProductOptionValueAttributes, "id" | "position" | "swatchHex" | "imageUrl" | "archivedAt">;

export class ProductOptionValue
    extends Model<ProductOptionValueAttributes, ProductOptionValueCreationAttributes>
    implements ProductOptionValueAttributes
{
    public id!: number;
    public optionId!: number;
    public value!: string;
    public position!: number;
    public swatchHex!: string | null;
    public imageUrl!: string | null;
    public archivedAt!: Date | null;

    public option?: ProductOption;

    public readonly createdAt!: Date;
    public readonly updatedAt!: Date;
}

ProductOptionValue.init(
    {
        id: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true, allowNull: false, autoIncrement: true },
        optionId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
        value: { type: DataTypes.STRING(50), allowNull: false },
        position: { type: DataTypes.SMALLINT.UNSIGNED, allowNull: false, defaultValue: 0 },
        swatchHex: { type: DataTypes.CHAR(7), allowNull: true, defaultValue: null },
        imageUrl: { type: DataTypes.TEXT, allowNull: true, defaultValue: null },
        archivedAt: { type: DataTypes.DATE, allowNull: true, defaultValue: null },
    },
    {
        sequelize,
        tableName: "ProductOptionValues",
        modelName: "ProductOptionValue",
        indexes: [{ name: "idx_value_option_value", unique: true, fields: ["optionId", "value"] }],
    },
);
