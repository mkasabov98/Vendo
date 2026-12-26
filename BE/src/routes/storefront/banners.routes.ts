import { NextFunction, Request, Response, Router } from "express";
import { currentBanner } from "../../services/banners.service";

// Public (no login): the one banner the storefront shows right now, texts already filled in.
// Cached briefly by browsers; a paused/ended promotion disappears within that time.
const router = Router();

router.get("/current", async (_req: Request, res: Response, next: NextFunction) => {
    try {
        res.set("Cache-Control", "public, max-age=30");
        res.json({ banner: await currentBanner() });
    } catch (error) {
        next(error);
    }
});

export default router;
