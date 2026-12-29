import { Component, Input, OnChanges, OnDestroy, OnInit } from "@angular/core";
import { Router } from "@angular/router";
import { ButtonModule } from "primeng/button";
import { take } from "rxjs";
import { PublicBanner } from "../models/banner.models";
import { BannerService } from "../services/banner.service";
import { CartService } from "../services/cart.service";
import { ProductsService } from "../services/products.service";
import { AuthService } from "../../auth/services/auth.service";
import { UserRoles } from "../../auth/models/auth.models";
import { ToastService } from "../../shared/services/toast.service";
import { BannerBackground, bannerBackground } from "../../shared/constants/banner-backgrounds";

// Campaign banner: "hero" on the home page, "slim" bar on the other storefront pages, and the admin
// preview (preview = true: buttons do nothing, no closing). Layout follows the banner's own width
// (container queries), so the admin's mobile preview looks like a real phone.
@Component({
    selector: "app-promo-banner",
    imports: [ButtonModule],
    templateUrl: "./promo-banner.component.html",
    styleUrl: "./promo-banner.component.scss",
    standalone: true,
})
export class PromoBannerComponent implements OnInit, OnChanges, OnDestroy {
    @Input({ required: true }) banner!: PublicBanner;
    @Input() variant: "hero" | "slim" = "hero";
    @Input() preview = false;

    bg!: BannerBackground;
    countdown: string | null = null;
    copied = false;
    applying = false;
    private timer?: ReturnType<typeof setInterval>;

    constructor(
        private bannerService: BannerService,
        private cartService: CartService,
        private productsService: ProductsService,
        private authService: AuthService,
        private toastService: ToastService,
        private router: Router,
    ) {}

    ngOnInit(): void {
        this.timer = setInterval(() => this.tick(), 1000);
    }

    ngOnChanges(): void {
        this.bg = bannerBackground(this.banner.backgroundKey);
        this.tick();
    }

    ngOnDestroy(): void {
        clearInterval(this.timer);
    }

    get gradient(): string {
        return `linear-gradient(120deg, ${this.bg.stops.join(", ")})`;
    }

    private tick() {
        if (!this.banner?.showCountdown || !this.banner.endsAt) {
            this.countdown = null;
            return;
        }
        const ms = new Date(this.banner.endsAt).getTime() - Date.now();
        if (ms <= 0) {
            this.countdown = null;
            if (!this.preview) this.bannerService.expired(); // the offer ended: look for the next banner
            return;
        }
        const s = Math.floor(ms / 1000);
        const d = Math.floor(s / 86400);
        const h = Math.floor((s % 86400) / 3600);
        const m = Math.floor((s % 3600) / 60);
        const pad = (n: number) => String(n).padStart(2, "0");
        this.countdown = d > 0 ? `${d}d ${pad(h)}h ${pad(m)}m` : `${pad(h)}h ${pad(m)}m ${pad(s % 60)}s`;
    }

    async copy() {
        if (this.preview || !this.banner.code) return;
        try {
            await navigator.clipboard.writeText(this.banner.code);
            this.copied = true;
            setTimeout(() => (this.copied = false), 2000);
        } catch {
            this.toastService.show(`Your code: ${this.banner.code}`, "info");
        }
    }

    // Logged in: apply to the cart (one code per order — the better code wins, the message says which).
    // Guest: codes need an account, so the code is kept and applied right after login.
    apply() {
        const code = this.banner.code;
        if (this.preview || !code || this.applying) return;
        if (this.authService.loggedUserSubject.getValue().role !== UserRoles.User) {
            this.cartService.setPendingCode(code);
            this.toastService.show(`Log in or create an account to use ${code}. We'll apply it right after you log in.`, "info", 7000);
            return;
        }
        this.applying = true;
        this.cartService
            .applyDiscountCode(code)
            .pipe(take(1))
            .subscribe({
                next: (res) => {
                    this.applying = false;
                    const d = res.discount;
                    if (res.decision === "replace" && d?.code === code && d.applied) {
                        this.toastService.show(d.savings > 0 ? `${code} applied: you save $${d.savings.toFixed(2)}.` : `${code} is in your cart and will apply to the items you add.`, "success");
                    } else {
                        this.toastService.show(res.message, d?.code === code && !d.applied ? "warn" : "info", 7000);
                    }
                },
                error: (err) => {
                    this.applying = false;
                    this.toastService.show(err?.error?.message ?? `We couldn't apply ${code}.`, "error");
                },
            });
    }

    // Button → storefront filtered by the banner's category
    openCta() {
        if (this.preview || !this.banner.cta) return;
        const current = this.productsService.filtersSubject.getValue();
        this.productsService.filtersSubject.next({ ...current, categories: [this.banner.cta.categoryId], searchString: "", options: {} });
        this.router.navigate(["/vendo"]);
        window.scrollTo({ top: 0, behavior: "smooth" });
    }

    close() {
        if (!this.preview) this.bannerService.dismiss(this.banner);
    }
}
