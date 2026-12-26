import { PublicBanner } from "../../storefront/models/banner.models";

// Admin banners API (/app/admin/banners). See PROMOTIONS-PLAN.md Stage 7.
export type BannerStatus = "live" | "hidden" | "scheduled" | "ended" | "disabled" | "promotion_not_live";

export interface AdminBanner {
    id: number;
    name: string;
    headline: string; // as typed, with placeholders
    subtext: string | null;
    backgroundKey: string;
    promotionId: number | null;
    promotion: { id: number; name: string; code: string | null; startsAt: string | null; endsAt: string | null } | null;
    ctaLabel: string | null;
    ctaCategoryId: number | null;
    ctaCategoryName: string | null;
    showCountdown: boolean;
    startsAt: string | null;
    endsAt: string | null;
    effectiveStartsAt: string | null; // own date, or the promotion's
    effectiveEndsAt: string | null;
    isEnabled: boolean;
    status: BannerStatus;
    overlapsWith: { id: number; name: string }[];
    rendered: PublicBanner; // what the storefront shows
    createdAt: string;
    updatedAt: string;
}

export interface BannerInput {
    name: string;
    headline: string;
    subtext: string | null;
    backgroundKey: string;
    promotionId: number | null;
    ctaLabel: string | null;
    ctaCategoryId: number | null;
    showCountdown: boolean;
    startsAt: string | null;
    endsAt: string | null;
    isEnabled: boolean;
}

export interface BannerPreview {
    banner: PublicBanner;
    errors: { path: string; message: string }[];
}

export const BANNER_STATUS_LABEL: Record<BannerStatus, string> = {
    live: "Live",
    hidden: "Hidden — a newer banner is live",
    scheduled: "Scheduled",
    ended: "Ended",
    disabled: "Disabled",
    promotion_not_live: "Promotion not live",
};

export const BANNER_STATUS_SEVERITY: Record<BannerStatus, "success" | "info" | "warn" | "secondary" | "danger"> = {
    live: "success",
    hidden: "warn",
    scheduled: "info",
    ended: "secondary",
    disabled: "secondary",
    promotion_not_live: "warn",
};

export const PLACEHOLDER_HELP: { key: string; text: string }[] = [
    { key: "{value}", text: "the discount, e.g. “20% off” or “$20 off”" },
    { key: "{code}", text: "the promotion's code" },
    { key: "{minOrder}", text: "the minimum order, e.g. “$100”" },
    { key: "{endsAt}", text: "the end date, e.g. “Dec 31”" },
    { key: "{description}", text: "the promotion's customer-facing description" },
];
