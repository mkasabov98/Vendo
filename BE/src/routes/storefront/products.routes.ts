import { Router } from "express";
import { validate } from "../../middlewares/validate.middleware";
import { productIdParams } from "../../validation/product.schemas";
import { getAllCategories, getAllProducts, getProductById, getSpecificProducts } from "../../controllers/storefront/products.controller";

// Public router
const router = Router();

router.get("/categories", getAllCategories);
router.get("/specificProducts", getSpecificProducts);
router.get("/:productId", validate({ params: productIdParams }), getProductById);
router.get("/", getAllProducts);

export default router;
