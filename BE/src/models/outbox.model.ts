import { DataTypes, Model, Optional } from "sequelize";
import sequelize from "../config/database";

// Transactional outbox: external side effects (Stripe refunds, emails, admin alerts) are inserted
// here in the SAME database transaction as the change that causes them, then executed by the
// outbox worker with retries (services/outbox.service.ts). A side effect is recorded if and only
// if its cause was committed, and it is never silently lost when Stripe/Brevo fail.
export type OutboxStatus = "pending" | "processing" | "done" | "failed";

interface OutboxAttributes {
    id: number;
    type: string;
    payload: Record<string, unknown>;
    dedupeKey: string | null;
    status: OutboxStatus;
    attempts: number;
    nextAttemptAt: Date;
    lockedUntil: Date | null;
    lastError: string | null;
    processedAt: Date | null;
}

type OutboxCreationAttributes = Optional<OutboxAttributes, "id" | "dedupeKey" | "status" | "attempts" | "nextAttemptAt" | "lockedUntil" | "lastError" | "processedAt">;

export class Outbox extends Model<OutboxAttributes, OutboxCreationAttributes> implements OutboxAttributes {
    public id!: number;
    public type!: string;
    public payload!: Record<string, unknown>;
    public dedupeKey!: string | null;
    public status!: OutboxStatus;
    public attempts!: number;
    public nextAttemptAt!: Date;
    public lockedUntil!: Date | null;
    public lastError!: string | null;
    public processedAt!: Date | null;

    public readonly createdAt!: Date;
    public readonly updatedAt!: Date;
}

Outbox.init(
    {
        id: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true, autoIncrement: true, allowNull: false },
        type: { type: DataTypes.STRING(64), allowNull: false },
        payload: {
            type: DataTypes.JSON,
            allowNull: false,
            // MySQL returns JSON columns parsed, MariaDB (JSON = LONGTEXT) returns a string: accept both.
            get() {
                const raw = this.getDataValue("payload") as unknown;
                return typeof raw === "string" ? JSON.parse(raw) : raw;
            },
        },
        // Same key = same side effect (e.g. "refund-order-30"): enqueued at most once.
        dedupeKey: { type: DataTypes.STRING(191), allowNull: true },
        status: { type: DataTypes.STRING(16), allowNull: false, defaultValue: "pending" },
        attempts: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
        nextAttemptAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
        lockedUntil: { type: DataTypes.DATE, allowNull: true },
        lastError: { type: DataTypes.TEXT, allowNull: true },
        processedAt: { type: DataTypes.DATE, allowNull: true },
    },
    {
        sequelize,
        tableName: "Outbox",
        modelName: "Outbox",
        indexes: [
            { name: "ux_outbox_dedupe_key", unique: true, fields: ["dedupeKey"] },
            { name: "ix_outbox_status_next_attempt", fields: ["status", "nextAttemptAt"] },
        ],
    },
);
