import { z } from "zod";
import { idParams, nonEmptyString } from "./common.schemas";

// POST /app/admin/categories
export const createCategorySchema = z.strictObject({
    categoryName: nonEmptyString(255),
});

export const categoryIdParams = idParams("id");
