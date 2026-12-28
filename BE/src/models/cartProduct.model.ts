import { DataTypes, Model, Optional } from "sequelize";
import sequelize from "../config/database";
import { Product } from "./product.model";
import type { ProductVariant } from "./productVariant.model";

interface CartProductAttributes {
    id: number;
    cartId: number;
    productId: number; // kept next to variantId: product-level queries (admin cart counts) use it
    variantId: number;
    quantity: number;
}

interface CartProductCreationAttributes
    extends Optional<CartProductAttributes, "id"> {}

export class CartProduct
    extends Model<CartProductAttributes, CartProductCreationAttributes>
    implements CartProductAttributes
{
    public id!: number;
    public cartId!: number;
    public productId!: number;
    public variantId!: number;
    public quantity!: number;

    public Product?: Product;
    public Variant?: ProductVariant;

    public readonly createdAt!: Date;
    public readonly updatedAt!: Date;
}

CartProduct.init(
    {
        id: {
            type: DataTypes.INTEGER.UNSIGNED,
            allowNull: false,
            autoIncrement: true,
            primaryKey: true,
        },
        cartId: {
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
        quantity: {
            type: DataTypes.INTEGER.UNSIGNED,
            allowNull: false,
            defaultValue: 1,
            validate: {
                min: 1

            }
        },
    },
    {
        sequelize,
        tableName: "CartProducts",
        modelName: "CartProduct",
        // One line per variant (two sizes of a product are two lines). When modifiers (engraving, gift
        // wrap) are added, the key becomes (cartId, variantId, modifiersHash); the API already uses line ids.
        indexes: [{ name: "idx_cart_variant", unique: true, fields: ["cartId", "variantId"] }],
    }
);
