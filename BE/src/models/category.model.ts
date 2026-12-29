import { DataTypes, Model, Optional } from "sequelize";
import sequelize from "../config/database";
import type { SizeGuide } from "../validation/sizeGuide.schemas";

interface productCategoryAttributes {
    id: number;
    categoryName: string;
    isActive: boolean;
    sizeGuide: SizeGuide | null; // shown for products of the category without their own (PART2 Phase 3)
}

interface ProductCategoryCreationAttributes extends Optional<productCategoryAttributes, "id" | "sizeGuide"> {}

export class ProductCategory extends Model<productCategoryAttributes, ProductCategoryCreationAttributes> implements productCategoryAttributes {
    public id!: number;
    public categoryName!: string;
    public isActive!: boolean;
    public sizeGuide!: SizeGuide | null;

    public readonly createdAt!: Date;
    public readonly updatedAt!: Date;
}

ProductCategory.init(
    {
        id: {
            type: DataTypes.INTEGER.UNSIGNED,
            autoIncrement: true,
            allowNull: false,
            primaryKey: true,
        },
        categoryName: {
            type: DataTypes.STRING,
            allowNull: false,
        },
        isActive: {
            type: DataTypes.BOOLEAN,
            allowNull: false,
            defaultValue: true,
        },
        sizeGuide: {
            type: DataTypes.JSON,
            allowNull: true,
            defaultValue: null,
            // MySQL returns JSON columns parsed, MariaDB (JSON = LONGTEXT) returns a string: accept both.
            get() {
                const raw = this.getDataValue("sizeGuide") as unknown;
                return typeof raw === "string" ? JSON.parse(raw) : (raw ?? null);
            },
        },
    },
    {
        sequelize,
        tableName: "ProductCategories",
        modelName: "ProductCategory",
        // Named index instead of column-level `unique: true`: sync({ alter: true }) re-applies
        // column-level UNIQUE on every boot and MySQL adds another index each time
        // (categoryName_2, categoryName_3, ...). Named indexes are matched by name and created only once.
        // The name matches the index that already exists in deployed databases.
        indexes: [{ name: "categoryName", unique: true, fields: ["categoryName"] }],
    }
);
