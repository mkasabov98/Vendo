// Admin promotions API (/app/admin/promotions). Money in dollars, percentages as 10 = 10%.
// See PROMOTIONS-PLAN.md (Stage 5) for the rules behind these fields.

export type PromotionStatus = "draft" | "scheduled" | "active" | "paused" | "expired" | "exhausted" | "archived";
export type PromotionCodeKind = "shared" | "personal";
export type PromotionDiscountType = "percent" | "fixed";
export type PromotionAudience = "all" | "new" | "inactive" | "top_spenders";

export interface AdminPromotion {
    id: number;
    systemKey: string | null;
    isSystem: boolean;
    name: string;
    description: string;
    codeKind: PromotionCodeKind;
    code: string | null; // shared promotions
    codePrefix: string | null; // personal promotions
    codesIssued: number | null; // personal promotions
    discountType: PromotionDiscountType;
    percentOff: number | null;
    amountOff: number | null;
    maxDiscount: number | null;
    minSubtotal: number | null;
    minItems: number | null;
    firstOrderOnly: boolean;
    audience: PromotionAudience;
    audienceDays: number | null;
    audienceMinSpent: number | null;
    totalLimit: number | null;
    perCustomerLimit: number;
    startsAt: string | null;
    endsAt: string | null;
    validityDays: number | null;
    showInMyDiscounts: boolean;
    publishedAt: string | null;
    isPaused: boolean;
    archivedAt: string | null;
    status: PromotionStatus;
    usage: { used: number; totalLimit: number | null; paidOrders: number; revenue: number; discountGiven: number };
    locked: { code: boolean; codeKind: boolean; discountType: boolean };
    createdAt: string;
    updatedAt: string;
}

export interface AdminPromotionsParams {
    status?: PromotionStatus | "all";
    kind?: PromotionCodeKind | "all";
    type?: PromotionDiscountType | "all";
    search?: string;
    sortBy?: "createdAt" | "name" | "used" | "revenue" | "endsAt";
    sortDir?: "asc" | "desc";
    pageNumber?: number; // 1-based
    itemsPerPage?: number;
}

export interface AdminPromotionsResponse {
    data: AdminPromotion[];
    meta: { totalItems: number; pageNumber: number; itemsPerPage: number; totalPages: number; statusCounts: Partial<Record<PromotionStatus, number>> };
}

// Body of POST (all required fields) / PATCH (any subset)
export interface PromotionInput {
    name: string;
    description: string;
    codeKind: PromotionCodeKind;
    code?: string;
    codePrefix?: string | null;
    discountType: PromotionDiscountType;
    percentOff?: number | null;
    amountOff?: number | null;
    maxDiscount?: number | null;
    minSubtotal?: number | null;
    minItems?: number | null;
    firstOrderOnly?: boolean;
    audience?: PromotionAudience;
    audienceDays?: number | null;
    audienceMinSpent?: number | null;
    totalLimit?: number | null;
    perCustomerLimit?: number;
    startsAt?: string | null;
    endsAt?: string | null;
    validityDays?: number | null;
    showInMyDiscounts?: boolean;
    publish?: boolean; // create only
}

export interface PromotionSaveResponse {
    promotion: AdminPromotion;
    warnings: string[];
}

// 400/409 bodies carry the failing fields
export interface PromotionFieldError {
    path: string;
    message: string;
}

export interface PromotionCode {
    id: number;
    code: string;
    userId: number | null;
    email: string | null;
    issuedAt: string;
    expiresAt: string | null;
    uses: number;
    lastOrderId: number | null;
    status: "available" | "used" | "expired";
    terms: { discountType: PromotionDiscountType; percentOff: number | null; amountOff: number | null; minSubtotal: number | null } | null;
}

export interface PromotionCodesResponse {
    data: PromotionCode[];
    meta: { totalItems: number; pageNumber: number; itemsPerPage: number; totalPages: number; codeKind: PromotionCodeKind };
}

export interface IssueCodesResponse {
    issued: { userId: number; email: string; code: string; expiresAt: string | null }[];
    skipped: { userId: number; reason: "not_found" | "not_a_customer" | "already_has_code" }[];
}

export interface PromotionStats {
    range: { from: string; to: string };
    orders: number;
    revenue: number;
    discountGiven: number;
    averageOrderValue: number | null;
    averageOrderValueOthers: number | null;
    newCustomers: number;
    returningCustomers: number;
    perDay: { day: string; uses: number; revenue: number }[];
    recentOrders: { orderId: number; email: string; orderStatus: number; total: number; discount: number; use: string; code: string; createdAt: string }[];
}

export interface MarginImpact {
    effectivePercent: number | null;
    belowCost: number;
    totalActive: number;
    products: { id: number; name: string; finalPrice: number; supplyPrice: number; priceAfter: number; lossPerUnit: number }[];
}

export const PROMOTION_STATUS_LABEL: Record<PromotionStatus, string> = {
    draft: "Draft",
    scheduled: "Scheduled",
    active: "Active",
    paused: "Paused",
    expired: "Expired",
    exhausted: "Used up",
    archived: "Archived",
};

export const PROMOTION_STATUS_SEVERITY: Record<PromotionStatus, "success" | "info" | "warn" | "danger" | "secondary" | "contrast"> = {
    draft: "secondary",
    scheduled: "info",
    active: "success",
    paused: "warn",
    expired: "secondary",
    exhausted: "danger",
    archived: "contrast",
};

export const AUDIENCE_LABEL: Record<PromotionAudience, string> = {
    all: "All customers",
    new: "New customers",
    inactive: "Inactive customers",
    top_spenders: "Top spenders",
};

// Issuing codes from an Excel list of e-mails (EXCEL-TEMPLATES-PLAN.md Phase 6): ImportResult<CodesImportSummary>
export interface CodesImportSummary {
    promotion: string;
    rows: number;
    toIssue: number; // check: will get a code; import: got one
    alreadyHave: number;
    noAccount: number;
    notCustomer: number;
    duplicates: number;
    issuedSince: string | null; // after an import: for "Download issued codes"
}
