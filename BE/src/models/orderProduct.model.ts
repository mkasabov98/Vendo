import { DataTypes, Model, Optional } from "sequelize";
import sequelize from "../config/database";

interface OrderProductAttributes {
    id: number;
    orderId: number;
    productId: number;
    variantId: number;
    priceAtPurchase: number;
    quantity: number;
    // Snapshots taken at checkout: order history, e-mails and profit must not change when the
    // catalogue does (product renamed, option removed, supply price changed).
    productName: string;
    variantLabel: string | null; // "Red / M", null for a product without options
    sku: string | null;
    imageUrl: string | null;
    supplyPriceAtPurchase: number;
}

interface OrderProductCreationAttributes
    extends Optional<OrderProductAttributes, "id"> {}

export class OrderProduct
    extends Model<OrderProductAttributes, OrderProductCreationAttributes>
    implements OrderProductAttributes
{
    public id!: number;
    public orderId!: number;
    public productId!: number;
    public variantId!: number;
    public priceAtPurchase!: number;
    public quantity!: number;
    public productName!: string;
    public variantLabel!: string | null;
    public sku!: string | null;
    public imageUrl!: string | null;
    public supplyPriceAtPurchase!: number;

    public readonly createdAt!: Date;
    public readonly updatedAt!: Date;
}

OrderProduct.init(
    {
        id: {
            type: DataTypes.INTEGER.UNSIGNED,
            allowNull: false,
            primaryKey: true,
            autoIncrement: true,
        },
        orderId: {
            type: DataTypes.INTEGER.UNSIGNED,
            allowNull: false,
        },
        productId: {
            type: DataTypes.INTEGER.UNSIGNED,
            allowNull: false,
        },
        variantId: {
            type: DataTypes.INTEGER.UNSIGNED,
            allowNull: false,
        },
        priceAtPurchase: {
            type: DataTypes.DECIMAL(10, 2),
            allowNull: false,
        },
        quantity: {
            type: DataTypes.INTEGER.UNSIGNED,
            allowNull: false,
            defaultValue: 1,
        },
        productName: {
            type: DataTypes.STRING(255),
            allowNull: false,
        },
        variantLabel: {
            type: DataTypes.STRING(255),
            allowNull: true,
            defaultValue: null,
        },
        sku: {
            type: DataTypes.STRING(64),
            allowNull: true,
            defaultValue: null,
        },
        imageUrl: {
            type: DataTypes.TEXT,
            allowNull: true,
            defaultValue: null,
        },
        supplyPriceAtPurchase: {
            type: DataTypes.DECIMAL(10, 2),
            allowNull: false,
        },
    },
    {
        sequelize,
        tableName: "OrderProducts",
        modelName: "OrderProduct",
        indexes: [
            {
                unique: false,
                fields: ["orderId", "productId"],
            },
        ],
    }
);
