import { Router } from "express";
import { validate } from "../../middlewares/validate.middleware";
import {
    createPromotionSchema,
    exportCodesQuery,
    importCodesQuery,
    issueCodesSchema,
    listCodesQuery,
    listPromotionsQuery,
    marginImpactSchema,
    promotionIdParams,
    statsQuery,
    updatePromotionSchema,
} from "../../validation/promotion.schemas";
import * as c from "../../controllers/admin/admin-promotions.controller";
import { exportLimiter, importLimiter } from "../../middlewares/rateLimit.middleware";
import { uploadXlsx } from "../../middlewares/upload.middleware";

// Protected by authenticate + requireRole(Admin) in routes/admin/index.ts
const router = Router();
const byId = validate({ params: promotionIdParams });

router.get("/", validate({ query: listPromotionsQuery }), c.listPromotions);
router.post("/", validate({ body: createPromotionSchema }), c.createPromotion);
router.post("/margin-impact", validate({ body: marginImpactSchema }), c.marginImpact);
router.get("/:id", byId, c.getPromotion);
router.patch("/:id", validate({ params: promotionIdParams, body: updatePromotionSchema }), c.updatePromotion);
router.delete("/:id", byId, c.deletePromotion);
router.post("/:id/publish", byId, c.publishPromotion);
router.post("/:id/pause", byId, c.pausePromotion);
router.post("/:id/resume", byId, c.resumePromotion);
router.post("/:id/archive", byId, c.archivePromotion);
router.post("/:id/duplicate", byId, c.duplicatePromotion);
router.get("/:id/codes", validate({ params: promotionIdParams, query: listCodesQuery }), c.listCodes);
router.post("/:id/codes", validate({ params: promotionIdParams, body: issueCodesSchema }), c.issueCodes);
// Excel (EXCEL-TEMPLATES-PLAN.md Phase 6)
router.get("/:id/codes/export", exportLimiter, validate({ params: promotionIdParams, query: exportCodesQuery }), c.exportCodes);
router.get("/:id/codes/template", exportLimiter, byId, c.codesTemplate);
router.post("/:id/codes/import", importLimiter, validate({ params: promotionIdParams, query: importCodesQuery }), uploadXlsx, c.importCodes);
router.get("/:id/stats", validate({ params: promotionIdParams, query: statsQuery }), c.promotionStats);

export default router;
