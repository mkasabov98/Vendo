import { NextFunction, Response } from "express";
import { AuthRequest } from "../../middlewares/authenticate.middleware";
import * as svc from "../../services/promotions/adminPromotions.service";
import { buildCodesTemplate, buildCodesWorkbook, codesFilename, codesPromotion, importCodesFile, MAX_EXPORT_CODES } from "../../services/promotions/codesExcel";
import { sendWorkbook } from "../../lib/excel/write";
import { logger } from "../../lib/logger";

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

// ── Excel (EXCEL-TEMPLATES-PLAN.md Phase 6) ──────────────────────────────────────────────────────

// GET /app/admin/promotions/:id/codes/export?search&status&issuedSince — holds customer e-mails
export const exportCodes = handle(async (req, res) => {
    const query = res.locals.query as { search?: string; status?: string; issuedSince?: Date };
    const { promotion, codes } = await svc.allCodes(idOf(req), query, MAX_EXPORT_CODES);
    await sendWorkbook(res, codesFilename(promotion, query.issuedSince ? "issued-codes" : "codes"), buildCodesWorkbook(codes));
    logger.info({ event: "excel.export", kind: "promotion_codes", rows: codes.length }, "Promotion codes exported (personal data)");
});

// GET /app/admin/promotions/:id/codes/template — a list of e-mails to issue codes to
export const codesTemplate = handle(async (req, res) => {
    const promotion = await codesPromotion(idOf(req));
    await sendWorkbook(res, codesFilename(promotion, "customers-template"), buildCodesTemplate(promotion));
});

// POST /app/admin/promotions/:id/codes/import?dryRun=true|false — multipart, field "file".
// 200: a check or a successful import; 422: problems, nothing issued.
export const importCodes = handle(async (req, res) => {
    const dryRun = (res.locals.query as { dryRun?: string }).dryRun === "true";
    const result = await importCodesFile(idOf(req), req.file!.buffer, { dryRun });
    logger.info(
        { event: "excel.import", kind: "promotion_codes", dryRun: String(dryRun), rows: result.summary.rows, problems: result.problems.filter((p) => p.severity !== "warning").length },
        dryRun ? "Code list checked" : result.ok ? "Codes issued from a list" : "Code list refused",
    );
    res.status(!dryRun && !result.ok ? 422 : 200).json(result);
});
