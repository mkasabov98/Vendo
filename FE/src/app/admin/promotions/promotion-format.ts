import { AdminPromotion, AUDIENCE_LABEL } from "../models/admin-promotions.models";

const usd = (n: number) => `$${n.toFixed(2)}`;

// "10% off", "15% off (up to $40.00)", "$20.00 off"
export function promotionValue(p: Pick<AdminPromotion, "discountType" | "percentOff" | "amountOff" | "maxDiscount">): string {
    if (p.discountType === "fixed") return `${usd(p.amountOff ?? 0)} off`;
    return `${p.percentOff ?? 0}% off` + (p.maxDiscount ? ` (up to ${usd(p.maxDiscount)})` : "");
}

// ["Min. order $100.00", "3+ items", "First order", "Inactive 90+ days", "Max 1 per customer"]
export function promotionConditions(p: AdminPromotion, { includeLimits = false } = {}): string[] {
    const out: string[] = [];
    if (p.minSubtotal) out.push(`Min. order ${usd(p.minSubtotal)}`);
    if (p.minItems) out.push(`${p.minItems}+ items`);
    if (p.firstOrderOnly) out.push("First order only");
    if (p.audience === "new") out.push(`Registered ≤ ${p.audienceDays} days`);
    if (p.audience === "inactive") out.push(`No order in ${p.audienceDays}+ days`);
    if (p.audience === "top_spenders") out.push(`Spent ≥ ${usd(p.audienceMinSpent ?? 0)}`);
    if (includeLimits) {
        out.push(p.totalLimit ? `${p.totalLimit} uses in total` : "Unlimited uses");
        out.push(`${p.perCustomerLimit} per customer`);
        if (p.codeKind === "personal" && p.validityDays) out.push(`Each code valid ${p.validityDays} days`);
    }
    return out;
}

export const audienceLabel = (p: AdminPromotion) => AUDIENCE_LABEL[p.audience];
