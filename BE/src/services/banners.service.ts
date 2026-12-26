import { BadRequestError, NotFoundError } from "../errors/AppError";
import { Banner, BannerCreationAttributes } from "../models/banner.model";
import { ProductCategory } from "../models/category.model";
import { DiscountCode } from "../models/discountCode.model";
import { Promotion } from "../models/promotion.model";
import { PromotionStatus, promotionStatuses } from "./promotions/adminPromotions.service";

// Campaign banners (PROMOTIONS-PLAN.md Stage 7).
//  - Which banner is shown: enabled, inside its window (its own dates, or the linked promotion's when
//    it has none), linked promotion live (active); if several qualify, the latest start wins.
//  - Placeholders in the texts are filled from the linked promotion, so a banner never shows stale
//    terms. Unknown placeholders, or ones the promotion cannot fill, are rejected when saving.

export const PLACEHOLDERS = ["code", "value", "minOrder", "endsAt", "description"] as const;
type Placeholder = (typeof PLACEHOLDERS)[number];

type BannerWithRelations = Banner & { Promotion?: Promotion | null; CtaCategory?: ProductCategory | null };

export type BannerStatus = "live" | "hidden" | "scheduled" | "ended" | "disabled" | "promotion_not_live";

interface RenderContext {
    promotion: Promotion | null;
    code: string | null; // the promotion's shared code
}

// ── Placeholders ─────────────────────────────────────────────────────────────

const money = (cents: number) => (cents % 100 === 0 ? `$${cents / 100}` : `$${(cents / 100).toFixed(2)}`);
const shortDate = (d: Date) => new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

function placeholderValue(name: Placeholder, ctx: RenderContext): string | null {
    const p = ctx.promotion;
    if (!p) return null;
    switch (name) {
        case "code":
            return ctx.code;
        case "value":
            return p.discountType === "percent" ? `${(p.percentBp ?? 0) / 100}% off` : `${money(p.amountOffCents ?? 0)} off`;
        case "minOrder":
            return p.minSubtotalCents ? money(p.minSubtotalCents) : null;
        case "endsAt":
            return p.endsAt ? shortDate(p.endsAt) : null;
        case "description":
            return p.description;
    }
}

const PLACEHOLDER_RE = /\{([^{}]*)\}/g;

// Errors for a text: unknown placeholders, or placeholders the linked promotion cannot fill
export function placeholderErrors(text: string | null, ctx: RenderContext, field: string): { path: string; message: string }[] {
    if (!text) return [];
    const errors: { path: string; message: string }[] = [];
    for (const [, raw] of text.matchAll(PLACEHOLDER_RE)) {
        if (!(PLACEHOLDERS as readonly string[]).includes(raw)) {
            errors.push({ path: field, message: `unknown placeholder {${raw}} (allowed: ${PLACEHOLDERS.map((x) => `{${x}}`).join(", ")})` });
        } else if (!ctx.promotion) {
            errors.push({ path: field, message: `{${raw}} needs a linked promotion` });
        } else if (placeholderValue(raw as Placeholder, ctx) === null) {
            const why = raw === "code" ? "has no shared code" : raw === "minOrder" ? "has no minimum order" : raw === "endsAt" ? "has no end date" : "cannot fill it";
            errors.push({ path: field, message: `{${raw}}: the linked promotion ${why}` });
        }
    }
    return errors;
}

// Unknown or unfillable placeholders are left as typed (only in previews; saving rejects them)
export function renderText(text: string | null, ctx: RenderContext): string | null {
    if (text === null) return null;
    return text.replace(PLACEHOLDER_RE, (whole, raw) =>
        (PLACEHOLDERS as readonly string[]).includes(raw) ? (placeholderValue(raw as Placeholder, ctx) ?? whole) : whole,
    );
}

// ── Windows and status ───────────────────────────────────────────────────────

export function effectiveWindow(b: Pick<Banner, "startsAt" | "endsAt">, promotion: Promotion | null) {
    return {
        startsAt: b.startsAt ?? promotion?.startsAt ?? null,
        endsAt: b.endsAt ?? promotion?.endsAt ?? null,
    };
}

function ownStatus(b: Banner, promotion: Promotion | null, promotionStatus: PromotionStatus | undefined, now: Date): Exclude<BannerStatus, "hidden"> {
    if (!b.isEnabled) return "disabled";
    const w = effectiveWindow(b, promotion);
    if (w.endsAt && now >= new Date(w.endsAt)) return "ended";
    if (w.startsAt && now < new Date(w.startsAt)) return "scheduled";
    if (b.promotionId && promotionStatus !== "active") return "promotion_not_live";
    return "live";
}

async function loadAll(where: Record<string, unknown> = {}): Promise<BannerWithRelations[]> {
    return (await Banner.findAll({
        where,
        include: [
            { model: Promotion, as: "Promotion" },
            { model: ProductCategory, as: "CtaCategory", attributes: ["id", "categoryName", "isActive"] },
        ],
        order: [["id", "ASC"]],
    })) as BannerWithRelations[];
}

async function sharedCodes(promotionIds: number[]): Promise<Map<number, string>> {
    if (!promotionIds.length) return new Map();
    const codes = await DiscountCode.findAll({ where: { promotionId: promotionIds, userId: null }, attributes: ["promotionId", "code"] });
    return new Map(codes.map((c) => [c.promotionId!, c.code]));
}

// Latest effective start wins; banners without a start count from their creation; then the most recently edited
const startKey = (b: Banner, p: Promotion | null) => +new Date(effectiveWindow(b, p).startsAt ?? b.createdAt);

interface Evaluated {
    banner: BannerWithRelations;
    status: BannerStatus;
    code: string | null;
}

async function evaluateAll(now = new Date()): Promise<Evaluated[]> {
    const banners = await loadAll();
    const promotions = banners.map((b) => b.Promotion).filter((p): p is Promotion => !!p);
    const [statuses, codes] = await Promise.all([promotionStatuses(promotions, now), sharedCodes(promotions.map((p) => p.id))]);
    const evaluated: Evaluated[] = banners.map((b) => ({
        banner: b,
        status: ownStatus(b, b.Promotion ?? null, b.Promotion ? statuses.get(b.Promotion.id) : undefined, now),
        code: b.Promotion ? (codes.get(b.Promotion.id) ?? null) : null,
    }));
    // A banner whose texts need promotion values it cannot get (e.g. the promotion was deleted) is not shown
    for (const e of evaluated) {
        const ctx = { promotion: e.banner.Promotion ?? null, code: e.code };
        if (e.status === "live" && (placeholderErrors(e.banner.headline, ctx, "headline").length || placeholderErrors(e.banner.subtext, ctx, "subtext").length)) {
            e.status = "promotion_not_live";
        }
    }
    const live = evaluated
        .filter((e) => e.status === "live")
        .sort((a, b) => startKey(b.banner, b.banner.Promotion ?? null) - startKey(a.banner, a.banner.Promotion ?? null) || +new Date(b.banner.updatedAt) - +new Date(a.banner.updatedAt));
    live.slice(1).forEach((e) => (e.status = "hidden")); // only one banner at a time
    return evaluated;
}

// ── Public shape (storefront) ────────────────────────────────────────────────

export function toPublic(b: Banner, promotion: Promotion | null, code: string | null, category?: ProductCategory | null) {
    const ctx = { promotion, code };
    const w = effectiveWindow(b, promotion);
    const cta = b.ctaLabel && b.ctaCategoryId && (category?.isActive ?? true) ? { label: b.ctaLabel, categoryId: b.ctaCategoryId } : null;
    return {
        id: b.id,
        version: b.updatedAt ? new Date(b.updatedAt).getTime() : 0, // closing a banner hides this version; an edit shows it again
        headline: renderText(b.headline, ctx)!,
        subtext: renderText(b.subtext, ctx),
        backgroundKey: b.backgroundKey,
        code, // shared code of the linked promotion (Copy / Apply to cart)
        cta,
        endsAt: w.endsAt,
        showCountdown: !!b.showCountdown && !!w.endsAt,
    };
}

export async function currentBanner(now = new Date()) {
    const all = await evaluateAll(now);
    const live = all.find((e) => e.status === "live");
    return live ? toPublic(live.banner, live.banner.Promotion ?? null, live.code, live.banner.CtaCategory) : null;
}

// ── Admin ────────────────────────────────────────────────────────────────────

export interface BannerInput {
    name?: string;
    headline?: string;
    subtext?: string | null;
    backgroundKey?: BannerCreationAttributes["backgroundKey"];
    promotionId?: number | null;
    ctaLabel?: string | null;
    ctaCategoryId?: number | null;
    showCountdown?: boolean;
    startsAt?: Date | null;
    endsAt?: Date | null;
    isEnabled?: boolean;
}

const windowsOverlap = (a: { startsAt: Date | null; endsAt: Date | null }, b: { startsAt: Date | null; endsAt: Date | null }) =>
    (a.startsAt ? +new Date(a.startsAt) : -Infinity) < (b.endsAt ? +new Date(b.endsAt) : Infinity) &&
    (b.startsAt ? +new Date(b.startsAt) : -Infinity) < (a.endsAt ? +new Date(a.endsAt) : Infinity);

function toAdmin(e: Evaluated, all: Evaluated[]) {
    const b = e.banner;
    const p = b.Promotion ?? null;
    const w = effectiveWindow(b, p);
    const overlaps = all
        .filter((o) => o !== e && o.banner.isEnabled && b.isEnabled && o.status !== "ended" && e.status !== "ended")
        .filter((o) => windowsOverlap(w, effectiveWindow(o.banner, o.banner.Promotion ?? null)))
        .map((o) => ({ id: o.banner.id, name: o.banner.name }));
    return {
        id: b.id,
        name: b.name,
        headline: b.headline,
        subtext: b.subtext,
        backgroundKey: b.backgroundKey,
        promotionId: b.promotionId,
        promotion: p ? { id: p.id, name: p.name, code: e.code, endsAt: p.endsAt, startsAt: p.startsAt } : null,
        ctaLabel: b.ctaLabel,
        ctaCategoryId: b.ctaCategoryId,
        ctaCategoryName: b.CtaCategory?.categoryName ?? null,
        showCountdown: !!b.showCountdown,
        startsAt: b.startsAt,
        endsAt: b.endsAt,
        effectiveStartsAt: w.startsAt,
        effectiveEndsAt: w.endsAt,
        isEnabled: !!b.isEnabled,
        status: e.status,
        overlapsWith: overlaps, // banners that could be live at the same time (only the latest start is shown)
        rendered: toPublic(b, p, e.code, b.CtaCategory),
        createdAt: b.createdAt,
        updatedAt: b.updatedAt,
    };
}

export async function listBanners() {
    const all = await evaluateAll();
    return all.map((e) => toAdmin(e, all)).sort((a, b) => (a.status === "live" ? -1 : b.status === "live" ? 1 : +new Date(b.createdAt) - +new Date(a.createdAt)));
}

export async function getBanner(id: number) {
    const all = await evaluateAll();
    const e = all.find((x) => x.banner.id === id);
    if (!e) throw new NotFoundError("Banner not found");
    return toAdmin(e, all);
}

const DEFAULTS: Partial<BannerCreationAttributes> = {
    subtext: null, promotionId: null, ctaLabel: null, ctaCategoryId: null, showCountdown: false, startsAt: null, endsAt: null, isEnabled: true, backgroundKey: "brand",
};

// Rules across fields and with the linked promotion / category. Also used by the preview (errors are returned, not thrown).
async function check(state: BannerCreationAttributes) {
    const errors: { path: string; message: string }[] = [];
    let promotion: Promotion | null = null;
    let code: string | null = null;
    if (state.promotionId) {
        promotion = await Promotion.findByPk(state.promotionId);
        if (!promotion) errors.push({ path: "promotionId", message: "promotion not found" });
        else if (promotion.codeKind !== "shared") errors.push({ path: "promotionId", message: "only promotions with a shared code can be shown on a banner" });
        else if (promotion.archivedAt) errors.push({ path: "promotionId", message: "the promotion is archived" });
        else code = (await DiscountCode.findOne({ where: { promotionId: promotion.id, userId: null } }))?.code ?? null;
        if (errors.length) promotion = null;
    }
    let category: ProductCategory | null = null;
    if ((state.ctaLabel && !state.ctaCategoryId) || (!state.ctaLabel && state.ctaCategoryId)) {
        errors.push({ path: state.ctaLabel ? "ctaCategoryId" : "ctaLabel", message: "a button needs both a label and a category" });
    } else if (state.ctaCategoryId) {
        category = await ProductCategory.findByPk(state.ctaCategoryId);
        if (!category) errors.push({ path: "ctaCategoryId", message: "category not found" });
    }
    const ctx = { promotion, code };
    errors.push(...placeholderErrors(state.headline ?? null, ctx, "headline"), ...placeholderErrors(state.subtext ?? null, ctx, "subtext"));
    const w = effectiveWindow(state as Banner, promotion);
    if (state.startsAt && state.endsAt && state.endsAt <= state.startsAt) errors.push({ path: "endsAt", message: "must be after the start" });
    if (state.showCountdown && !w.endsAt) errors.push({ path: "showCountdown", message: "a countdown needs an end date (the banner's or the promotion's)" });
    return { errors, promotion, code, category };
}

function throwIfErrors(errors: { path: string; message: string }[]) {
    if (errors.length) throw new BadRequestError(`Invalid request: ${errors[0].path} - ${errors[0].message}`, { errors });
}

const clean = (input: BannerInput): Partial<BannerCreationAttributes> => {
    const out: Partial<BannerCreationAttributes> = {};
    for (const [k, v] of Object.entries(input)) if (v !== undefined) (out as Record<string, unknown>)[k] = typeof v === "string" && k !== "headline" && k !== "name" && v.trim() === "" ? null : v;
    return out;
};

export async function createBanner(input: BannerInput, adminId: number) {
    const state = { ...DEFAULTS, ...clean(input) } as BannerCreationAttributes;
    const { errors } = await check(state);
    throwIfErrors(errors);
    const b = await Banner.create({ ...state, createdBy: adminId, updatedBy: adminId });
    return getBanner(b.id);
}

export async function updateBanner(id: number, input: BannerInput, adminId: number) {
    const b = await Banner.findByPk(id);
    if (!b) throw new NotFoundError("Banner not found");
    const state = { ...b.get(), ...clean(input) } as BannerCreationAttributes;
    const { errors } = await check(state);
    throwIfErrors(errors);
    const editable = ["name", "headline", "subtext", "backgroundKey", "promotionId", "ctaLabel", "ctaCategoryId", "showCountdown", "startsAt", "endsAt", "isEnabled"] as const;
    await b.update({ ...Object.fromEntries(editable.map((k) => [k, state[k] ?? (k === "showCountdown" || k === "isEnabled" ? false : null)])), updatedBy: adminId });
    return getBanner(id);
}

export async function deleteBanner(id: number) {
    const b = await Banner.findByPk(id);
    if (!b) throw new NotFoundError("Banner not found");
    await b.destroy();
}

// What the storefront would show for these (unsaved) form values, plus the errors saving would report
export async function previewBanner(input: BannerInput) {
    const state = { ...DEFAULTS, name: "preview", headline: "", ...clean(input) } as BannerCreationAttributes;
    const { errors, promotion, code, category } = await check(state);
    const b = { ...state, id: 0, updatedAt: null } as unknown as Banner;
    return { banner: toPublic(b, promotion, code, category), errors };
}
