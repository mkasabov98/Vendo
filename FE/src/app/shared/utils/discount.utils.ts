import { cartDiscount, cartTotals } from "../../storefront/models/cart.models";

const usd = (n: number) => `$${n.toFixed(2)}`;

// "10% off", "15% off (up to $40.00)", "$20.00 off"
export function discountValueLabel(d: Pick<cartDiscount, "type" | "percentage" | "amountOff" | "maxDiscount">): string {
    if (d.type === "fixed" && d.amountOff !== null) return `${usd(d.amountOff)} off`;
    if (d.percentage !== null) return `${d.percentage}% off` + (d.maxDiscount ? ` (up to ${usd(d.maxDiscount)})` : "");
    return "Discount";
}

// ["Min. order $100.00", "3+ items"]
export function discountConditions(d: Pick<cartDiscount, "minSubtotal" | "minItems">): string[] {
    const out: string[] = [];
    if (d.minSubtotal) out.push(`Min. order ${usd(d.minSubtotal)}`);
    if (d.minItems) out.push(`${d.minItems}+ items`);
    return out;
}

// Label of the discount line in order summaries: "Discount (10%)" or "Discount (HOLIDAY20)"
export function discountSummaryLabel(totals: cartTotals | null, discount: cartDiscount | null): string {
    if (totals?.discountPercentage) return `Discount (${totals.discountPercentage}%)`;
    if (discount?.code) return `Discount (${discount.code})`;
    return "Discount";
}

// "Expires today", "Expires in 5 days", "Expires on Jan 24, 2027"
export function expiryLabel(iso: string | null, now = new Date()): string | null {
    if (!iso) return null;
    const d = new Date(iso);
    const days = Math.ceil((d.getTime() - now.getTime()) / 86_400_000);
    if (days <= 0) return "Expired";
    if (days === 1) return "Expires within a day";
    if (days <= 14) return `Expires in ${days} days`;
    return `Expires on ${d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`;
}
