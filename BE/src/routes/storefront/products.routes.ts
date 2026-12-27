import { Router } from "express";
import { validate } from "../../middlewares/validate.middleware";
import { productIdParams } from "../../validation/product.schemas";
import { getAllCategories, getAllProducts, getProductById, getSpecificProducts } from "../../controllers/storefront/products.controller";
import { productsQuery, specificProductsQuery } from "../../validation/query.schemas";

// Public router
const router = Router();

router.get("/categories", getAllCategories);
router.get("/specificProducts", validate({ query: specificProductsQuery }), getSpecificProducts);
router.get("/:productId", validate({ params: productIdParams }), getProductById);
router.get("/", validate({ query: productsQuery }), getAllProducts);

export default router;
