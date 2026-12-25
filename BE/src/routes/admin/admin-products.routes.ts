import { Router } from "express";
import { validate } from "../../middlewares/validate.middleware";
import { bulkUpdateProductsSchema, createProductSchema, productIdParams, updateProductSchema } from "../../validation/product.schemas";
import { createProduct, updateProduct, getAdminProducts, getProductCartCount, deleteProduct, bulkUpdateProducts } from "../../controllers/admin/admin-products.controller";

// Protected by authenticate + requireRole(Admin) in routes/admin/index.ts
const router = Router();

router.get("/", getAdminProducts);
router.post("/create", validate({ body: createProductSchema }), createProduct);
router.patch("/bulk-update", validate({ body: bulkUpdateProductsSchema }), bulkUpdateProducts);
router.patch("/update/:productId", validate({ params: productIdParams, body: updateProductSchema }), updateProduct);
router.get("/:productId/cart-count", validate({ params: productIdParams }), getProductCartCount);
router.delete("/delete/:productId", validate({ params: productIdParams }), deleteProduct);

export default router;
