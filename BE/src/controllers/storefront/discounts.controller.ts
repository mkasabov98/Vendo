import { NextFunction, Response } from "express";
import { Op } from "sequelize";
import { AuthRequest } from "../../middlewares/authenticate.middleware";
import { DiscountCode } from "../../models/discountCode.model";
import { DiscountRedemption } from "../../models/discountRedemption.model";
import { Promotion } from "../../models/promotion.model";
import { loadCartView } from "../../services/cartView.service";
import { isCartReason } from "../../services/promotions/discountEngine";
import { CodeWithPromotion, describeDiscount, evaluateCode, loadCustomerContext } from "../../services/promotions/promotion.service";

// GET /app/discounts — the customer's "My discounts" tab:
//   available: personal codes + shared codes the admin chose to show, usable now (or once the cart
//              qualifies: "Add $12.40 more…"), and upcoming ones (not started yet)
//   history:   codes the customer used, and personal codes that expired or are no longer available
type Status = "available" | "upcoming" | "used" | "expired" | "unavailable";

const HISTORY_LIMIT = 20;

export const getMyDiscounts = async (req: AuthRequest, res: Response, next: NextFunction) => {
    const userId = req.user.id;
    try {
        const [view, customer, personal, sharedPromotions, usedRows] = await Promise.all([
            loadCartView(userId),
            loadCustomerContext(userId),
            DiscountCode.findAll({ where: { userId }, include: [{ model: Promotion, as: "Promotion" }], order: [["createdAt", "DESC"]] }),
            Promotion.findAll({
                where: { codeKind: "shared", showInMyDiscounts: true, publishedAt: { [Op.ne]: null }, archivedAt: null },
                include: [{ model: DiscountCode, as: "codes" }],
            }),
            DiscountRedemption.findAll({ where: { userId, status: "consumed" }, attributes: ["discountCodeId", "createdAt"] }),
        ]);
        const usedAt = new Map(usedRows.map((r) => [r.discountCodeId, r.createdAt]));

        const shared = sharedPromotions.flatMap((p) =>
            ((p as Promotion & { codes: DiscountCode[] }).codes ?? []).map((c) => Object.assign(c, { Promotion: p }) as CodeWithPromotion),
        );
        const sharedIds = new Set(shared.map((c) => c.id));
        // Shared codes the customer used but that are no longer shown (ended, hidden): still in history
        const usedSharedIds = [...usedAt.keys()].filter((id) => !sharedIds.has(id) && !personal.some((c) => c.id === id));
        const usedShared = usedSharedIds.length
            ? await DiscountCode.findAll({ where: { id: usedSharedIds }, include: [{ model: Promotion, as: "Promotion" }] })
            : [];

        const all = [...(personal as CodeWithPromotion[]), ...shared, ...(usedShared as CodeWithPromotion[])];
        const items = await Promise.all(
            all.map(async (code) => {
                const e = await evaluateCode(code, userId, view.items, { customer, ignoreOwnPending: true });
                const d = describeDiscount(e);
                const isPersonal = code.userId !== null;
                const reason = e.evaluation.eligible === false ? e.evaluation.reason : null;
                let status: Status;
                if (reason === null || isCartReason(reason)) status = "available";
                else if (reason === "NOT_STARTED") status = "upcoming";
                else if (reason === "EXPIRED") status = "expired";
                else if (reason === "ALREADY_USED") status = "used";
                else status = "unavailable";

                // Shared codes are only listed while usable/upcoming, or once used by this customer
                if (!isPersonal && status !== "available" && status !== "upcoming" && status !== "used") return null;
                // Someone else's code / draft: never listed (cannot happen for own codes, defensive)
                if (reason === "NOT_FOUND") return null;

                const promotion = e.promotion;
                const expiresAt = [code.expirationDate, promotion?.endsAt].filter(Boolean).map((x) => new Date(x)).sort((a, b) => +a - +b)[0] ?? null;
                return {
                    ...d,
                    status,
                    kind: isPersonal ? "personal" : "shared",
                    startsAt: promotion?.startsAt ?? null,
                    expiresAt,
                    usedAt: usedAt.get(code.id) ?? null,
                    inCart: view.cart.discountCodeId === code.id,
                };
            }),
        );

        const listed = items.filter((x): x is NonNullable<typeof x> => x !== null);
        const byExpiry = (a: { expiresAt: Date | null }, b: { expiresAt: Date | null }) =>
            (a.expiresAt ? +a.expiresAt : Infinity) - (b.expiresAt ? +b.expiresAt : Infinity);
        res.status(200).json({
            available: listed.filter((x) => x.status === "available" || x.status === "upcoming").sort(byExpiry),
            history: listed
                .filter((x) => x.status !== "available" && x.status !== "upcoming")
                .sort((a, b) => +(b.usedAt ?? b.expiresAt ?? 0) - +(a.usedAt ?? a.expiresAt ?? 0))
                .slice(0, HISTORY_LIMIT),
        });
    } catch (error) {
        next(error);
    }
};
