import { DataTypes, Model, Optional } from "sequelize";
import sequelize from "../config/database";

// Stock sheets that were imported (EXCEL-TEMPLATES-PLAN.md Phase 5). Every downloaded stock sheet has its
// own id (in its hidden Meta sheet). A sheet with "Add / remove" values can be imported only once:
// importing it again would add the same amounts twice. A sheet that only sets stock ("Set stock to") may
// be imported again (setting the same numbers twice changes nothing), so it is recorded only once.
interface StockSheetImportAttributes {
    sheetId: string; // UUID from the sheet's Meta sheet
    importedBy: number | null; // admin user id (no foreign key: the record outlives deleted admins)
    changes: number; // variants changed by the import
}

type StockSheetImportCreationAttributes = Optional<StockSheetImportAttributes, "importedBy">;

export class StockSheetImport extends Model<StockSheetImportAttributes, StockSheetImportCreationAttributes> implements StockSheetImportAttributes {
    public sheetId!: string;
    public importedBy!: number | null;
    public changes!: number;

    public readonly createdAt!: Date; // when it was imported
    public readonly updatedAt!: Date;
}

StockSheetImport.init(
    {
        sheetId: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
        importedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, defaultValue: null },
        changes: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
    },
    {
        sequelize,
        tableName: "StockSheetImports",
        modelName: "StockSheetImport",
    },
);
