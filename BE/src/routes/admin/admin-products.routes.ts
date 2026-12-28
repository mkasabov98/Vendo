import { Router } from "express";
import { validate } from "../../middlewares/validate.middleware";
import { bulkUpdateProductsSchema, createProductSchema, productIdParams, updateProductSchema } from "../../validation/product.schemas";
import { createProduct, updateProduct, getAdminProducts, getAdminProduct, getProductCartCount, deleteProduct, bulkUpdateProducts } from "../../controllers/admin/admin-products.controller";
import { adminProductsQuery } from "../../validation/query.schemas";

// Protected by authenticate + requireRole(Admin) in routes/admin/index.ts
const router = Router();

router.get("/", validate({ query: adminProductsQuery }), getAdminProducts);
router.post("/create", validate({ body: createProductSchema }), createProduct);
router.patch("/bulk-update", validate({ body: bulkUpdateProductsSchema }), bulkUpdateProducts);
router.patch("/update/:productId", validate({ params: productIdParams, body: updateProductSchema }), updateProduct);
router.get("/:productId", validate({ params: productIdParams }), getAdminProduct);
router.get("/:productId/cart-count", validate({ params: productIdParams }), getProductCartCount);
router.delete("/delete/:productId", validate({ params: productIdParams }), deleteProduct);

export default router;
