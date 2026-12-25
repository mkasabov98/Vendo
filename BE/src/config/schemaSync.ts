import sequelize from "./database";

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
//  - a renamed field becomes a new empty column (the old one is kept, data is not copied).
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

    if (skipped.length > 0) {
        console.warn(
            `[schema-sync] Columns exist in the database but not in the models; NOT dropped (data kept): ${skipped.join(", ")}. ` +
                `Drop them manually once you are sure they are no longer needed.`,
        );
    }
}
