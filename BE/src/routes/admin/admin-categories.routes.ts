import { Router } from "express";
import { validate } from "../../middlewares/validate.middleware";
import { categoryIdParams, createCategorySchema } from "../../validation/category.schemas";
import { getCategories, createCategory, setCategoryActive, setCategoryInactive, getCategoriesAnalytics, getCategoryTopProducts } from "../../controllers/admin/admin-categories.controller";

// Protected by authenticate + requireRole(Admin) in routes/admin/index.ts
const router = Router();

router.get("/", getCategories);
router.post("/", validate({ body: createCategorySchema }), createCategory);
router.get("/analytics", getCategoriesAnalytics);
router.get("/:id/top-products", validate({ params: categoryIdParams }), getCategoryTopProducts);
router.patch("/:id/set-active", validate({ params: categoryIdParams }), setCategoryActive);
router.patch("/:id/set-inactive", validate({ params: categoryIdParams }), setCategoryInactive);

export default router;
