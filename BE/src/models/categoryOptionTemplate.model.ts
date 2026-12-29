import { DataTypes, Model, Optional } from "sequelize";
import sequelize from "../config/database";
import { OPTION_DISPLAY_TYPES, OptionDisplayType } from "./productOption.model";
import type { CategoryOptionTemplateValue } from "./categoryOptionTemplateValue.model";

// An option every product of a category usually has, e.g. "Size" for Clothing (PRODUCT-VARIANTS-PLAN-PART2.md
// Phase 1). Templates are COPIED into a product by the admin form; editing a template never changes existing
// products. When a product is saved, its option names / values that match a template of its category are
// stored with the template's spelling (services/catalog/templates.ts), so storefront filters can group them.
interface CategoryOptionTemplateAttributes {
    id: number;
    categoryId: number;
    name: string;
    displayType: OptionDisplayType;
    position: number;
}

type CategoryOptionTemplateCreationAttributes = Optional<CategoryOptionTemplateAttributes, "id" | "displayType" | "position">;

export class CategoryOptionTemplate
    extends Model<CategoryOptionTemplateAttributes, CategoryOptionTemplateCreationAttributes>
    implements CategoryOptionTemplateAttributes
{
    public id!: number;
    public categoryId!: number;
    public name!: string;
    public displayType!: OptionDisplayType;
    public position!: number;

    public values?: CategoryOptionTemplateValue[];

    public readonly createdAt!: Date;
    public readonly updatedAt!: Date;
}

CategoryOptionTemplate.init(
    {
        id: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true, allowNull: false, autoIncrement: true },
        categoryId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
        name: { type: DataTypes.STRING(50), allowNull: false },
        displayType: { type: DataTypes.ENUM(...OPTION_DISPLAY_TYPES), allowNull: false, defaultValue: "buttons" },
        position: { type: DataTypes.TINYINT.UNSIGNED, allowNull: false, defaultValue: 0 },
    },
    {
        sequelize,
        tableName: "CategoryOptionTemplates",
        modelName: "CategoryOptionTemplate",
        // Named indexes only (see category.model.ts for why not column-level unique)
        indexes: [{ name: "idx_tpl_category_name", unique: true, fields: ["categoryId", "name"] }],
    },
);
