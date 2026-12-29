import { DataTypes, Model, Optional } from "sequelize";
import sequelize from "../config/database";
import { ProductCategory } from "./category.model";
import type { SizeGuide } from "../validation/sizeGuide.schemas";

interface ProductAttributes {
    id: number;
    productCategoryId: number;
    name: string;
    description: string;
    supplyPrice: number;
    margin: number; //percent
    finalPrice: number; // with variants: lowest price of the active variants ("From $X"), see services/catalog/aggregates.ts
    maxPrice: number | null; // highest price of the active variants
    hasOptions: boolean; // the product has options (Size, Color, ...): the customer must choose a variant
    imageUrl: string;
    stock: number; // with variants: total stock of the active variants
    starReview: number;
    reviewsCount: number;
    isActive: boolean;
    sizeGuide: SizeGuide | null; // own size guide; null = the category's (PART2 Phase 3)
}

export type ProductCreationAttributes = Optional<ProductAttributes, "id" | "finalPrice" | "maxPrice" | "hasOptions" | "imageUrl" | "stock" | "starReview" | "isActive" | "sizeGuide">;

export class Product extends Model<ProductAttributes, ProductCreationAttributes> implements ProductAttributes {
    public id!: number;
    public productCategoryId!: number;
    public name!: string;
    public description!: string;
    public supplyPrice!: number;
    public margin!: number;
    public finalPrice!: number;
    public maxPrice!: number | null;
    public hasOptions!: boolean;
    public imageUrl!: string;
    public stock!: number;
    public starReview!: number;
    public reviewsCount!: number;
    public isActive!: boolean;
    public sizeGuide!: SizeGuide | null;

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
        maxPrice: {
            type: DataTypes.DECIMAL(10, 2),
            allowNull: true,
            defaultValue: null,
        },
        hasOptions: {
            type: DataTypes.BOOLEAN,
            allowNull: false,
            defaultValue: false,
        },
        imageUrl: {
            type: DataTypes.TEXT,
            allowNull: false,
            defaultValue: "https://placehold.co/400x300?text=No+Image",
        },
        stock: {
            type: DataTypes.INTEGER.UNSIGNED,
            allowNull: false,
            defaultValue: 0,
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
        tableName: "Products",
        modelName: "Product",
    }
);

// No price hooks: with variants, finalPrice / maxPrice / stock / hasOptions are aggregates of the variants,
// written only by services/catalog (saveProduct.ts, aggregates.ts, stock.ts). Variant prices are computed
// there too (pricing.ts). Never set supplyPrice / margin / stock here directly.
