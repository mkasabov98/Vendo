import { QueryTypes } from "sequelize";
import sequelize from "./database";
import { logger } from "../lib/logger";

// Interim automatic schema updates (DB_SYNC=true) until versioned migrations replace this
// (see MIGRATIONS-PLAN.md).
//
// Runs sequelize.sync({ alter: true }), which creates missing tables, adds new columns and
// indexes, and modifies existing columns to match the models, with one exception: it never
// removes a column. Plain alter drops every column that is not in a model, data included
// (e.g. after a field is removed or renamed in a model). Those removals are skipped and logged
// so the column can be dropped by hand once it is confirmed to be unused.
//
// Known remaining limitations of alter (fixed by migrations):
//  - foreign keys are dropped and re-created on every boot (short table locks at startup);
//  - a risky column change (e.g. shortening a string) can fail the sync;
//  - a renamed field becomes a new empty column (the old one is kept, data is not copied);
//  - for a column with a foreign key, only the constraint is re-created: a NULL / NOT NULL change
//    is silently skipped. Such changes are applied by applyColumnFixups() below.
export async function syncSchema(): Promise<void> {
    const queryInterface = sequelize.getQueryInterface();
    const originalRemoveColumn = queryInterface.removeColumn;
    const skipped: string[] = [];

    queryInterface.removeColumn = async (tableName: unknown, columnName: string) => {
        const table = typeof tableName === "string" ? tableName : JSON.stringify(tableName);
        skipped.push(`${table}.${columnName}`);
    };

    try {
        await sequelize.sync({ alter: true });
    } finally {
        queryInterface.removeColumn = originalRemoveColumn;
    }

    await applyColumnFixups();

    // One line per column: a list would be cut at the field length limit.
    for (const column of skipped) {
        logger.warn(
            { event: "schema.column_not_dropped", columns: column },
            "Column is not in the models; NOT dropped (data kept). Drop it manually once it is no longer needed",
        );
    }
}

// Column changes that sync({ alter: true }) does not apply (see above). Each runs only if the
// column is not in the wanted state yet, so it is a no-op on every later boot.
// Move these into the baseline migration (MIGRATIONS-PLAN.md).
const COLUMN_FIXUPS = [
    {
        // Promotions: shared discount codes have no owner (PROMOTIONS-PLAN.md 3.2)
        table: "DiscountCodes",
        column: "userId",
        wantNullable: true,
        sql: "ALTER TABLE `DiscountCodes` MODIFY `userId` INT UNSIGNED NULL",
    },
];

async function applyColumnFixups(): Promise<void> {
    for (const fix of COLUMN_FIXUPS) {
        const rows = await sequelize.query<{ IS_NULLABLE: string }>(
            `SELECT IS_NULLABLE FROM INFORMATION_SCHEMA.COLUMNS
              WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table AND COLUMN_NAME = :column`,
            { replacements: { table: fix.table, column: fix.column }, type: QueryTypes.SELECT },
        );
        if (rows.length === 0) continue;
        const isNullable = rows[0].IS_NULLABLE === "YES";
        if (isNullable !== fix.wantNullable) {
            await sequelize.query(fix.sql);
            logger.info({ event: "schema.column_fixed", columns: `${fix.table}.${fix.column}` }, "Applied a column fix");
        }
    }
}
