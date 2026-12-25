import { DataTypes, Model, Optional } from "sequelize";
import sequelize from "../config/database";
import { OrderActorType } from "../enums/order-enums.enum";

// One row per order status change: who changed it, when and why (audit trail).

interface OrderStatusHistoryAttributes {
    id: number;
    orderId: number;
    fromStatus: number | null;
    toStatus: number;
    actorType: OrderActorType;
    actorId: number | null;
    reason: string | null;
}

type OrderStatusHistoryCreationAttributes = Optional<OrderStatusHistoryAttributes, "id" | "fromStatus" | "actorId" | "reason">;

export class OrderStatusHistory
    extends Model<OrderStatusHistoryAttributes, OrderStatusHistoryCreationAttributes>
    implements OrderStatusHistoryAttributes
{
    public id!: number;
    public orderId!: number;
    public fromStatus!: number | null;
    public toStatus!: number;
    public actorType!: OrderActorType;
    public actorId!: number | null;
    public reason!: string | null;

    public readonly createdAt!: Date;
}

OrderStatusHistory.init(
    {
        id: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true, autoIncrement: true, allowNull: false },
        orderId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
        fromStatus: { type: DataTypes.INTEGER, allowNull: true },
        toStatus: { type: DataTypes.INTEGER, allowNull: false },
        actorType: { type: DataTypes.STRING(16), allowNull: false },
        actorId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
        reason: { type: DataTypes.STRING(255), allowNull: true },
    },
    {
        sequelize,
        tableName: "OrderStatusHistory",
        modelName: "OrderStatusHistory",
        updatedAt: false,
        indexes: [{ name: "ix_order_status_history_order", fields: ["orderId", "createdAt"] }],
    },
);
