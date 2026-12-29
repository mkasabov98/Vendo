import { Router } from "express";
import { validate } from "../../middlewares/validate.middleware";
import { categoryIdParams, createCategorySchema, optionTemplatesSchema } from "../../validation/category.schemas";
import { categorySizeGuideSchema } from "../../validation/sizeGuide.schemas";
import { getCategories, createCategory, setCategoryActive, setCategoryInactive, getCategoriesAnalytics, getCategoryTopProducts, getOptionTemplates, putOptionTemplates, getSizeGuide, putSizeGuide } from "../../controllers/admin/admin-categories.controller";

// Protected by authenticate + requireRole(Admin) in routes/admin/index.ts
const router = Router();

router.get("/", getCategories);
router.post("/", validate({ body: createCategorySchema }), createCategory);
router.get("/analytics", getCategoriesAnalytics);
router.get("/:id/top-products", validate({ params: categoryIdParams }), getCategoryTopProducts);
router.get("/:id/option-templates", validate({ params: categoryIdParams }), getOptionTemplates);
router.put("/:id/option-templates", validate({ params: categoryIdParams, body: optionTemplatesSchema }), putOptionTemplates);
router.get("/:id/size-guide", validate({ params: categoryIdParams }), getSizeGuide);
router.put("/:id/size-guide", validate({ params: categoryIdParams, body: categorySizeGuideSchema }), putSizeGuide);
router.patch("/:id/set-active", validate({ params: categoryIdParams }), setCategoryActive);
router.patch("/:id/set-inactive", validate({ params: categoryIdParams }), setCategoryInactive);

export default router;
