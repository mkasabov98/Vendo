import { Component, Input, OnDestroy, OnInit } from "@angular/core";
import { cardProduct } from "../models/products.models";
import { DecimalPipe } from "@angular/common";
import { RouterLink } from "@angular/router";
import { Button } from "primeng/button";
import { TooltipModule } from "primeng/tooltip";
import { AuthService } from "../../auth/services/auth.service";
import { Subject, take, takeUntil } from "rxjs";
import { loggedUser, UserRoles } from "../../auth/models/auth.models";
import { NO_USER } from "../../shared/constants/constants";
import { CartService } from "../services/cart.service";
import { Router } from "@angular/router";
import { usePlaceholder } from "../../shared/utils/placeholder-image";

const MAX_SWATCHES = 5;

@Component({
    selector: "app-product-card",
    imports: [DecimalPipe, RouterLink, Button, TooltipModule],
    templateUrl: "./product-card.component.html",
    styleUrl: "./product-card.component.scss",
    standalone: true,
})
export class ProductCardComponent implements OnInit, OnDestroy {
    @Input() product!: cardProduct;

    private destroy$ = new Subject<void>();

    public UserRoles = UserRoles;
    public loggedUser: loggedUser = NO_USER;

    constructor(
        private authService: AuthService,
        private cartService: CartService,
        private router: Router,
    ) {}

    ngOnInit() {
        this.authService.loggedUserSubject.pipe(takeUntil(this.destroy$)).subscribe((user) => (this.loggedUser = user));
    }

    onImageError(event: Event) {
        usePlaceholder(event);
    }

    // With option filters, the card opens the only matching variant (?variant=)
    get linkParams(): Record<string, number> | null {
        return this.product.matchingVariantId ? { variant: this.product.matchingVariantId } : null;
    }

    // "Only 3 left" only for products without options: for a product with options the total spans all its
    // sizes / colours, so it says "Low stock" instead
    get badge(): string | null {
        if (this.product.stock === 0) return "Sold out";
        if (this.product.stock < 10) return this.product.hasOptions ? "Low stock" : `Only ${this.product.stock} left`;
        return null;
    }

    get swatches() {
        return this.product.optionSummary?.swatches ?? [];
    }

    get shownSwatches() {
        return this.swatches.slice(0, MAX_SWATCHES);
    }

    get moreSwatches(): number {
        return Math.max(0, this.swatches.length - MAX_SWATCHES);
    }

    get swatchNames(): string {
        return this.swatches.map((s) => s.value).join(", ");
    }

    get sizes(): number {
        return this.product.optionSummary?.sizes ?? 0;
    }

    get ratingLabel(): string {
        return this.product.reviewsCount > 0 && this.product.starReview
            ? `Rated ${Number(this.product.starReview).toFixed(1)} out of 5 (${this.product.reviewsCount} review${this.product.reviewsCount === 1 ? "" : "s"})`
            : "No reviews yet";
    }

    // The variants' prices differ: the card shows "From" the lowest
    get isPriceRange(): boolean {
        return this.product.maxPrice !== null && Number(this.product.maxPrice) > Number(this.product.finalPrice);
    }

    chooseOptions(event$: Event) {
        event$.stopPropagation();
        this.router.navigate(["/vendo/product", this.product.id], this.linkParams ? { queryParams: this.linkParams } : {});
    }

    // Products without options: adds their only variant (stock = the product's)
    addToCart(event$: Event) {
        event$.stopPropagation();
        if (this.product.stock === 0 || this.product.isActive === false || !this.product.defaultVariantId) return;
        this.cartService
            .addToCart(this.product.defaultVariantId, 1, this.product.stock, this.loggedUser.id === NO_USER.id)
            .pipe(take(1))
            .subscribe();
    }

    ngOnDestroy() {
        this.destroy$.next();
    }
}
