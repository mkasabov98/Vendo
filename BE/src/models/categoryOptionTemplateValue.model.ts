import { DataTypes, Model, Optional } from "sequelize";
import sequelize from "../config/database";
import type { CategoryOptionTemplate } from "./categoryOptionTemplate.model";

// A value of a category option template, e.g. "M" of Clothing's "Size". Its position is the order used by
// storefront filters (XS < S < M …); swatchHex is the colour a product gets when it sends none.
interface CategoryOptionTemplateValueAttributes {
    id: number;
    templateId: number;
    value: string;
    swatchHex: string | null;
    position: number;
}

type CategoryOptionTemplateValueCreationAttributes = Optional<CategoryOptionTemplateValueAttributes, "id" | "swatchHex" | "position">;

export class CategoryOptionTemplateValue
    extends Model<CategoryOptionTemplateValueAttributes, CategoryOptionTemplateValueCreationAttributes>
    implements CategoryOptionTemplateValueAttributes
{
    public id!: number;
    public templateId!: number;
    public value!: string;
    public swatchHex!: string | null;
    public position!: number;

    public template?: CategoryOptionTemplate;

    public readonly createdAt!: Date;
    public readonly updatedAt!: Date;
}

CategoryOptionTemplateValue.init(
    {
        id: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true, allowNull: false, autoIncrement: true },
        templateId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
        value: { type: DataTypes.STRING(50), allowNull: false },
        swatchHex: { type: DataTypes.CHAR(7), allowNull: true, defaultValue: null },
        position: { type: DataTypes.SMALLINT.UNSIGNED, allowNull: false, defaultValue: 0 },
    },
    {
        sequelize,
        tableName: "CategoryOptionTemplateValues",
        modelName: "CategoryOptionTemplateValue",
        indexes: [{ name: "idx_tplvalue_template_value", unique: true, fields: ["templateId", "value"] }],
    },
);
