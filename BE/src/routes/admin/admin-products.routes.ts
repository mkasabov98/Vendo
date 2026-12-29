import { Router } from "express";
import { exportLimiter, importLimiter } from "../../middlewares/rateLimit.middleware";
import { uploadXlsx } from "../../middlewares/upload.middleware";
import { validate } from "../../middlewares/validate.middleware";
import { bulkUpdateProductsSchema, createProductSchema, productIdParams, updateProductSchema } from "../../validation/product.schemas";
import { createProduct, updateProduct, getAdminProducts, getAdminProduct, getProductCartCount, deleteProduct, bulkUpdateProducts, exportAdminProducts, exportStockSheet, importStockSheet, productsTemplate, importProducts } from "../../controllers/admin/admin-products.controller";
import { adminProductsQuery, productsImportQuery, productsTemplateQuery, stockExportQuery, stockImportQuery } from "../../validation/query.schemas";

// Protected by authenticate + requireRole(Admin) in routes/admin/index.ts
const router = Router();

router.get("/", validate({ query: adminProductsQuery }), getAdminProducts);
// Before "/:productId", which would otherwise take "export" as an id
router.get("/export", exportLimiter, validate({ query: adminProductsQuery }), exportAdminProducts);
// Stock sheet (EXCEL-TEMPLATES-PLAN.md Phase 5). The limiter runs before the upload is read.
router.get("/stock/export", exportLimiter, validate({ query: stockExportQuery }), exportStockSheet);
router.post("/stock/import", importLimiter, validate({ query: stockImportQuery }), uploadXlsx, importStockSheet);
// Products from Excel (EXCEL-TEMPLATES-PLAN.md Phase 7)
router.get("/import/template", exportLimiter, validate({ query: productsTemplateQuery }), productsTemplate);
router.post("/import", importLimiter, validate({ query: productsImportQuery }), uploadXlsx, importProducts);
router.post("/create", validate({ body: createProductSchema }), createProduct);
router.patch("/bulk-update", validate({ body: bulkUpdateProductsSchema }), bulkUpdateProducts);
router.patch("/update/:productId", validate({ params: productIdParams, body: updateProductSchema }), updateProduct);
router.get("/:productId", validate({ params: productIdParams }), getAdminProduct);
router.get("/:productId/cart-count", validate({ params: productIdParams }), getProductCartCount);
router.delete("/delete/:productId", validate({ params: productIdParams }), deleteProduct);

export default router;
