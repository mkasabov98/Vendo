import { Router } from "express";
import { validate } from "../../middlewares/validate.middleware";
import { productIdParams } from "../../validation/product.schemas";
import { getAllCategories, getAllProducts, getOptionFilters, getProductById, getVariantsForCart } from "../../controllers/storefront/products.controller";
import { filtersQuery, productsQuery, variantsQuery } from "../../validation/query.schemas";

// Public router
const router = Router();

router.get("/categories", getAllCategories);
router.get("/filters", validate({ query: filtersQuery }), getOptionFilters);
router.get("/variants", validate({ query: variantsQuery }), getVariantsForCart);
router.get("/:productId", validate({ params: productIdParams }), getProductById);
router.get("/", validate({ query: productsQuery }), getAllProducts);

export default router;
