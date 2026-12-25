import { DataTypes, Model, Optional } from "sequelize";
import sequelize from "../config/database";

interface productCategoryAttributes {
    id: number;
    categoryName: string;
    isActive: boolean;
}

interface ProductCategoryCreationAttributes extends Optional<productCategoryAttributes, "id"> {}

export class ProductCategory extends Model<productCategoryAttributes, ProductCategoryCreationAttributes> implements productCategoryAttributes {
    public id!: number;
    public categoryName!: string;
    public isActive!: boolean;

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
