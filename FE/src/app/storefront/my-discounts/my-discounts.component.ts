import { Component, OnInit } from "@angular/core";
import { DatePipe } from "@angular/common";
import { RouterLink } from "@angular/router";
import { ButtonModule } from "primeng/button";
import { SkeletonModule } from "primeng/skeleton";
import { TagModule } from "primeng/tag";
import { take } from "rxjs";
import { CartService } from "../services/cart.service";
import { ToastService } from "../../shared/services/toast.service";
import { myDiscount, myDiscountStatus } from "../models/cart.models";
import { discountConditions, discountValueLabel, expiryLabel } from "../../shared/utils/discount.utils";

// Profile tab: the customer's codes (personal ones like the welcome code, and offers the shop shows
// to everyone), with Copy / Apply to cart, plus a history of used and expired codes.
@Component({
    selector: "app-my-discounts",
    imports: [DatePipe, RouterLink, ButtonModule, SkeletonModule, TagModule],
    templateUrl: "./my-discounts.component.html",
    styleUrl: "./my-discounts.component.scss",
    standalone: true,
})
export class MyDiscountsComponent implements OnInit {
    public isLoading = true;
    public loadFailed = false;
    public available: myDiscount[] = [];
    public history: myDiscount[] = [];
    public applyingCode: string | null = null;

    public readonly valueLabel = discountValueLabel;
    public readonly conditions = discountConditions;
    public readonly expiry = expiryLabel;

    public readonly statusLabel: Record<myDiscountStatus, string> = {
        available: "Available",
        upcoming: "Coming soon",
        used: "Used",
        expired: "Expired",
        unavailable: "Not available",
    };
    public readonly statusSeverity: Record<myDiscountStatus, "success" | "info" | "secondary" | "warn" | "danger"> = {
        available: "success",
        upcoming: "info",
        used: "secondary",
        expired: "secondary",
        unavailable: "warn",
    };

    constructor(private cartService: CartService, private toastService: ToastService) {}

    ngOnInit(): void {
        this.load();
    }

    load(): void {
        this.isLoading = true;
        this.loadFailed = false;
        this.cartService
            .getMyDiscounts()
            .pipe(take(1))
            .subscribe({
                next: (res) => {
                    this.available = res.available;
                    this.history = res.history;
                    this.isLoading = false;
                },
                error: () => {
                    this.loadFailed = true;
                    this.isLoading = false;
                },
            });
    }

    async copy(code: string): Promise<void> {
        try {
            await navigator.clipboard.writeText(code);
            this.toastService.show(`${code} copied`, "success", 2500);
        } catch {
            this.toastService.show(`Your code: ${code}`, "info");
        }
    }

    applyToCart(d: myDiscount): void {
        if (this.applyingCode) return;
        this.applyingCode = d.code;
        this.cartService
            .applyDiscountCode(d.code)
            .pipe(take(1))
            .subscribe({
                next: (res) => {
                    this.applyingCode = null;
                    const applied = res.discount?.code === d.code;
                    const severity = !applied ? "info" : res.discount?.applied ? "success" : "warn";
                    let text = res.message;
                    if (applied && res.discount?.applied && res.decision !== "keep") {
                        text =
                            res.discount.savings > 0
                                ? `${d.code} applied to your cart: you save $${res.discount.savings.toFixed(2)}.`
                                : `${d.code} is in your cart and will apply to the items you add.`;
                    }
                    this.toastService.show(text, severity);
                    this.load(); // refresh "In your cart" markers
                },
                error: (err) => {
                    this.applyingCode = null;
                    this.toastService.show(err?.error?.message ?? `We couldn't apply ${d.code}.`, "error");
                },
            });
    }
}
