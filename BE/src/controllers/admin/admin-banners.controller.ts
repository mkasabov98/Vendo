import { NextFunction, Response } from "express";
import { AuthRequest } from "../../middlewares/authenticate.middleware";
import * as svc from "../../services/banners.service";

type Handler = (req: AuthRequest, res: Response) => Promise<unknown>;
const handle = (fn: Handler) => async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
        await fn(req, res);
    } catch (error) {
        next(error);
    }
};
const idOf = (req: AuthRequest) => Number(req.params.id);

// GET /app/admin/banners
export const listBanners = handle(async (_req, res) => {
    res.json(await svc.listBanners());
});
// GET /app/admin/banners/:id
export const getBanner = handle(async (req, res) => {
    res.json(await svc.getBanner(idOf(req)));
});
// POST /app/admin/banners
export const createBanner = handle(async (req, res) => {
    res.status(201).json(await svc.createBanner(req.body, req.user.id));
});
// PATCH /app/admin/banners/:id
export const updateBanner = handle(async (req, res) => {
    res.json(await svc.updateBanner(idOf(req), req.body, req.user.id));
});
// DELETE /app/admin/banners/:id
export const deleteBanner = handle(async (req, res) => {
    await svc.deleteBanner(idOf(req));
    res.status(204).end();
});
// POST /app/admin/banners/preview  -> { banner (rendered as the storefront shows it), errors }
export const previewBanner = handle(async (req, res) => {
    res.json(await svc.previewBanner(req.body));
});
