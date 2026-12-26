import { NextFunction, Response } from "express";
import { AuthRequest } from "../../middlewares/authenticate.middleware";
import * as svc from "../../services/promotions/adminPromotions.service";

// Admin promotions API. Validation: validation/promotion.schemas.ts (query values in res.locals.query).
// Rules and money conversion: services/promotions/adminPromotions.service.ts.
type Handler = (req: AuthRequest, res: Response) => Promise<unknown>;
const handle = (fn: Handler) => async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
        await fn(req, res);
    } catch (error) {
        next(error);
    }
};
const idOf = (req: AuthRequest) => Number(req.params.id);

// GET /app/admin/promotions
export const listPromotions = handle(async (_req, res) => {
    res.json(await svc.listPromotions(res.locals.query ?? {}));
});

// GET /app/admin/promotions/:id
export const getPromotion = handle(async (req, res) => {
    res.json(await svc.getPromotion(idOf(req)));
});

// POST /app/admin/promotions  -> { promotion, warnings }
export const createPromotion = handle(async (req, res) => {
    res.status(201).json(await svc.createPromotion(req.body, req.user.id));
});

// PATCH /app/admin/promotions/:id  -> { promotion, warnings }
export const updatePromotion = handle(async (req, res) => {
    res.json(await svc.updatePromotion(idOf(req), req.body, req.user.id));
});

// POST /app/admin/promotions/:id/publish | pause | resume | archive | duplicate
export const publishPromotion = handle(async (req, res) => {
    res.json(await svc.publishPromotion(idOf(req), req.user.id));
});
export const pausePromotion = handle(async (req, res) => {
    res.json(await svc.setPaused(idOf(req), true, req.user.id));
});
export const resumePromotion = handle(async (req, res) => {
    res.json(await svc.setPaused(idOf(req), false, req.user.id));
});
export const archivePromotion = handle(async (req, res) => {
    res.json(await svc.archivePromotion(idOf(req), req.user.id));
});
export const duplicatePromotion = handle(async (req, res) => {
    res.status(201).json(await svc.duplicatePromotion(idOf(req), req.user.id));
});

// DELETE /app/admin/promotions/:id  (only never-used promotions)
export const deletePromotion = handle(async (req, res) => {
    await svc.deletePromotion(idOf(req));
    res.status(204).end();
});

// GET /app/admin/promotions/:id/codes
export const listCodes = handle(async (req, res) => {
    res.json(await svc.listCodes(idOf(req), res.locals.query ?? {}));
});

// POST /app/admin/promotions/:id/codes  { userIds }
export const issueCodes = handle(async (req, res) => {
    res.status(201).json(await svc.issueCodes(idOf(req), req.body.userIds));
});

// GET /app/admin/promotions/:id/stats?from&to
export const promotionStats = handle(async (req, res) => {
    res.json(await svc.promotionStats(idOf(req), res.locals.query ?? {}));
});

// POST /app/admin/promotions/margin-impact
export const marginImpact = handle(async (req, res) => {
    res.json(await svc.marginImpact(req.body));
});
