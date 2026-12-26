import { z } from "zod";
import { id, idParams, nonEmptyString } from "./common.schemas";
import { BANNER_BACKGROUNDS } from "../models/banner.model";

// Admin banners API. Rules involving the linked promotion / category (shared code only, placeholders
// the promotion can fill, countdown needs an end date) are checked in services/banners.service.ts.
const isoDate = z
    .string()
    .refine((s) => !Number.isNaN(Date.parse(s)), "must be a date/time (ISO 8601)")
    .transform((s) => new Date(s));
const nullableDate = z.union([z.null(), isoDate]);
const optionalText = (max: number) => z.union([z.null(), z.string().trim().max(max)]);

const bannerFields = {
    name: nonEmptyString(120),
    headline: nonEmptyString(120),
    subtext: optionalText(200),
    backgroundKey: z.enum(BANNER_BACKGROUNDS),
    promotionId: z.union([z.null(), id]),
    ctaLabel: optionalText(40),
    ctaCategoryId: z.union([z.null(), id]),
    showCountdown: z.boolean(),
    startsAt: nullableDate,
    endsAt: nullableDate,
    isEnabled: z.boolean(),
};

// POST /app/admin/banners
export const createBannerSchema = z.strictObject({
    ...bannerFields,
    subtext: bannerFields.subtext.optional(),
    backgroundKey: bannerFields.backgroundKey.optional(),
    promotionId: bannerFields.promotionId.optional(),
    ctaLabel: bannerFields.ctaLabel.optional(),
    ctaCategoryId: bannerFields.ctaCategoryId.optional(),
    showCountdown: bannerFields.showCountdown.optional(),
    startsAt: bannerFields.startsAt.optional(),
    endsAt: bannerFields.endsAt.optional(),
    isEnabled: bannerFields.isEnabled.optional(),
});

// PATCH /app/admin/banners/:id
export const updateBannerSchema = z.strictObject(bannerFields).partial();

// POST /app/admin/banners/preview — unsaved form values (headline may still be empty)
export const previewBannerSchema = z.strictObject({ ...bannerFields, name: z.string().max(120), headline: z.string().max(120) }).partial();

export const bannerIdParams = idParams("id");
