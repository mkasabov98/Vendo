import { Router } from "express";
import { validate } from "../../middlewares/validate.middleware";
import { bannerIdParams, createBannerSchema, previewBannerSchema, updateBannerSchema } from "../../validation/banner.schemas";
import * as c from "../../controllers/admin/admin-banners.controller";

// Protected by authenticate + requireRole(Admin) in routes/admin/index.ts
const router = Router();

router.get("/", c.listBanners);
router.post("/", validate({ body: createBannerSchema }), c.createBanner);
router.post("/preview", validate({ body: previewBannerSchema }), c.previewBanner);
router.get("/:id", validate({ params: bannerIdParams }), c.getBanner);
router.patch("/:id", validate({ params: bannerIdParams, body: updateBannerSchema }), c.updateBanner);
router.delete("/:id", validate({ params: bannerIdParams }), c.deleteBanner);

export default router;
