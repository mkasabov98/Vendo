// `npm run promo:backfill` — links pre-promotion discount codes and orders to the promotions model.
// Also runs automatically on every boot (app.ts); this script prints what it did.
// Requires the Promotions / DiscountRedemptions tables (boot once with DB_SYNC=true).
import "dotenv/config";
import sequelize from "../config/database";
import "../models/index";
import { backfillPromotions } from "../services/promotions/bootstrap";
import { formatError } from "../lib/sanitize";

backfillPromotions()
    .then(async (report) => {
        console.log("Promotions backfill done:", JSON.stringify(report));
        await sequelize.close();
    })
    .catch(async (err) => {
        console.error("Promotions backfill failed:", formatError(err));
        await sequelize.close();
        process.exit(1);
    });
