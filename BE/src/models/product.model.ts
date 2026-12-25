import { DataTypes, Model, Optional } from "sequelize";
import sequelize from "../config/database";
import { ProductCategory } from "./category.model";

interface ProductAttributes {
    id: number;
    productCategoryId: number;
    name: string;
    description: string;
    supplyPrice: number;
    margin: number; //percent
    finalPrice: number;
    imageUrl: string;
    stock: number; // quantity in stock
    starReview: number;
    reviewsCount: number;
    isActive: boolean;
}

export interface ProductCreationAttributes extends Optional<ProductAttributes, "id" | "finalPrice" | "imageUrl" | "stock" | "starReview" | "isActive"> {}

export class Product extends Model<ProductAttributes, ProductCreationAttributes> implements ProductAttributes {
    public id!: number;
    public productCategoryId!: number;
    public name!: string;
    public description!: string;
    public supplyPrice!: number;
    public margin!: number;
    public finalPrice!: number;
    public imageUrl!: string;
    public stock!: number;
    public starReview!: number;
    public reviewsCount!: number;
    public isActive!: boolean;

    public ProductCategory?: ProductCategory;

    public readonly createdAt!: Date;
    public readonly updatedAt!: Date;
}

Product.init(
    {
        id: {
            type: DataTypes.INTEGER.UNSIGNED,
            primaryKey: true,
            allowNull: false,
            autoIncrement: true,
        },
        productCategoryId: {
            type: DataTypes.INTEGER.UNSIGNED,
            allowNull: false,
            references: {
                model: ProductCategory,
                key: "id",
            },
        },
        name: {
            type: DataTypes.STRING,
            allowNull: false,
        },
        description: {
            type: DataTypes.TEXT,
            allowNull: false,
        },
        supplyPrice: {
            type: DataTypes.DECIMAL(10, 2),
            allowNull: false,
        },
        margin: {
            type: DataTypes.DECIMAL(5, 2),
            allowNull: false,
        },
        finalPrice: {
            type: DataTypes.DECIMAL(10, 2),
            allowNull: false,
        },
        imageUrl: {
            type: DataTypes.TEXT,
            allowNull: false,
            defaultValue: "https://placehold.co/400x300?text=No+Image",
        },
        stock: {
            type: DataTypes.INTEGER.UNSIGNED,
        },
        starReview: {
            type: DataTypes.DECIMAL(3, 2),
            defaultValue: null,
            allowNull: true,
            validate: { min: 1, max: 5 },
        },
        reviewsCount: {
            type: DataTypes.INTEGER.UNSIGNED,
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
        tableName: "Products",
        modelName: "Product",
    }
);

const computeFinalPrice = (product: Product) => Number(product.supplyPrice) * (1 + Number(product.margin) / 100);

// Creates: finalPrice must be set before validation because the column is NOT NULL.
Product.beforeValidate((product: Product) => {
    product.stock = product.stock ?? 0;
    product.finalPrice = computeFinalPrice(product);
});

// Updates via instance.save()/instance.update(): Sequelize decides which columns to write
// (the ones changed by the caller) BEFORE beforeValidate runs, so the finalPrice set there
// is silently dropped. beforeUpdate receives save()'s own options, so add the column here.
//
// Static Product.update(...) does NOT run these hooks: never change supplyPrice or margin
// through it, or finalPrice will be stale.
Product.beforeUpdate((product: Product, options) => {
    product.finalPrice = computeFinalPrice(product);
    if (product.changed("finalPrice") && options.fields && !options.fields.includes("finalPrice")) {
        options.fields.push("finalPrice");
    }
});
