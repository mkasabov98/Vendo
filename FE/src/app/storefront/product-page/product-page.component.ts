import { Component, OnDestroy, OnInit } from "@angular/core";
import { CommonModule, Location } from "@angular/common";
import { ActivatedRoute, Router, RouterModule } from "@angular/router";
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from "@angular/forms";
import { FormsModule } from "@angular/forms";
import { Subject, take, takeUntil } from "rxjs";

import { ButtonModule } from "primeng/button";
import { ImageModule } from "primeng/image";
import { TagModule } from "primeng/tag";
import { SkeletonModule } from "primeng/skeleton";
import { TabsModule } from "primeng/tabs";
import { RatingModule } from "primeng/rating";
import { ProgressBarModule } from "primeng/progressbar";
import { AvatarModule } from "primeng/avatar";
import { DividerModule } from "primeng/divider";
import { BreadcrumbModule } from "primeng/breadcrumb";
import { InputNumberModule } from "primeng/inputnumber";
import { FloatLabelModule } from "primeng/floatlabel";
import { TextareaModule } from "primeng/textarea";
import { SelectModule } from "primeng/select";
import { TooltipModule } from "primeng/tooltip";
import { MenuItem } from "primeng/api";

import { ProductsService } from "../services/products.service";
import { ReviewService } from "../services/review.service";
import { CartService } from "../services/cart.service";
import { AuthService } from "../../auth/services/auth.service";
import { ToastService } from "../../shared/services/toast.service";
import { productDetail, productOption, productVariant } from "../models/products.models";
import { productReview } from "../models/review.models";
import { loggedUser, UserRoles } from "../../auth/models/auth.models";
import { NO_USER } from "../../shared/constants/constants";
import { getInventoryStatus, getInventorySeverity, InventoryStatus, InventorySeverity } from "../../shared/utils/stock.utils";
import { LoadErrorComponent } from "../../shared/components/load-error/load-error.component";
import { failureText } from "../../shared/errors/failure";
import {
    Selection,
    ValueState,
    choose,
    findVariant,
    firstMissingOption,
    imageOfSelection,
    initialSelection,
    valueState,
} from "../../shared/utils/variant-selection";

@Component({
    selector: "app-product-page",
    standalone: true,
    imports: [
        LoadErrorComponent,
        CommonModule,
        RouterModule,
        ReactiveFormsModule,
        FormsModule,
        ButtonModule,
        ImageModule,
        TagModule,
        SkeletonModule,
        TabsModule,
        RatingModule,
        ProgressBarModule,
        AvatarModule,
        DividerModule,
        BreadcrumbModule,
        InputNumberModule,
        FloatLabelModule,
        TextareaModule,
        SelectModule,
        TooltipModule,
    ],
    templateUrl: "./product-page.component.html",
    styleUrl: "./product-page.component.scss",
})
export class ProductPageComponent implements OnInit, OnDestroy {
    private destroy$ = new Subject<void>();

    public product: productDetail | null = null;
    public reviews: productReview[] = [];
    public hasReviewed: boolean | null = null;
    public canReview: boolean | null = null;
    public loadingProduct = true;
    public loadingReviews = true;
    public productUnavailable = false;
    public loadError: string | null = null;
    public reviewsError: string | null = null;
    public submittingReview = false;
    public editingReview = false;

    public loggedUser: loggedUser = NO_USER;
    public readonly NO_USER = NO_USER;
    public UserRoles = UserRoles;
    public quantity = 1;
    public activeTab = 'description';

    // The customer's choice of options and the variant it points to (always set for a product without options)
    public selection: Selection = {};
    public selectedVariant: productVariant | null = null;
    // Items of the "dropdown" options, rebuilt when the selection changes (not on every change detection)
    public dropdownItems: Record<number, { label: string; value: number; disabled: boolean }[]> = {};

    public reviewForm = new FormGroup({
        starReview: new FormControl<number | null>(null, [Validators.required]),
        reviewText: new FormControl<string>(""),
    });

    public breadcrumbHome: MenuItem = { icon: "pi pi-home", routerLink: "/vendo" };
    public breadcrumbItems: MenuItem[] = [];

    constructor(
        private route: ActivatedRoute,
        private router: Router,
        private productsService: ProductsService,
        private reviewService: ReviewService,
        private cartService: CartService,
        private authService: AuthService,
        private toastService: ToastService,
        private location: Location,
    ) {}

    ngOnInit() {
        this.authService.loggedUserSubject
            .pipe(takeUntil(this.destroy$))
            .subscribe((user) => (this.loggedUser = user));

        this.route.params.pipe(takeUntil(this.destroy$)).subscribe((params) => {
            const id = parseInt(params["id"], 10);
            this.loadProduct(id);
            this.loadReviews(id);
        });

        if (this.route.snapshot.queryParams['tab'] === 'reviews') {
            this.activeTab = 'reviews';
            setTimeout(() => {
                document.querySelector('.p-tabs')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }, 300);
        }
    }

    loadProduct(id: number) {
        this.loadingProduct = true;
        this.productUnavailable = false;
        this.loadError = null;
        this.productsService
            .getProductById(id)
            .pipe(take(1))
            .subscribe({
                next: (product) => {
                    this.product = product;
                    const fromUrl = Number(this.route.snapshot.queryParamMap.get("variant")) || null;
                    this.selection = initialSelection(product.options, product.variants, fromUrl);
                    this.quantity = 1;
                    this.onSelectionChanged(false);
                    this.breadcrumbItems = [
                        {
                            label: product.ProductCategory.categoryName,
                            command: () => this.navigateToCategory(),
                            styleClass: "breadcrumb-category",
                        },
                        { label: product.name },
                    ];
                    this.loadingProduct = false;
                },
                error: (err) => {
                    this.loadingProduct = false;
                    // Only these say the product is gone (404, or an id that cannot exist)
                    if (err.status === 404 || err.status === 400) this.productUnavailable = true;
                    else this.loadError = failureText(err);
                },
            });
    }

    retry() {
        const id = parseInt(this.route.snapshot.params["id"], 10);
        this.loadProduct(id);
        this.loadReviews(id);
    }

    navigateToCategory() {
        if (!this.product) return;
        this.productsService.filtersSubject.next({
            categories: [this.product.ProductCategory.id],
            sortBy: undefined,
            searchString: "",
        });
        this.router.navigate(["/vendo"]);
    }

    loadReviews(id: number) {
        this.loadingReviews = true;
        this.reviewsError = null;
        this.reviewService
            .getReviews(id)
            .pipe(take(1))
            .subscribe({
                next: (res) => {
                    this.reviews = res.reviews;
                    this.hasReviewed = res.hasReviewed;
                    this.canReview = res.canReview;

                    if (this.product) {
                        this.product.reviewsCount = res.reviews.length;
                        this.product.starReview = res.reviews.length
                            ? res.reviews.reduce((sum, r) => sum + r.starReview, 0) / res.reviews.length
                            : null;
                    }

                    if (this.hasReviewed) {
                        const mine = this.reviews.find((r) => r.isOwn);
                        if (mine) {
                            this.reviewForm.patchValue({
                                starReview: mine.starReview,
                                reviewText: mine.review ?? "",
                            });
                        }
                    }
                    this.loadingReviews = false;
                },
                error: (err) => {
                    this.loadingReviews = false;
                    this.reviewsError = failureText(err);
                },
            });
    }

    get myReview(): productReview | undefined {
        return this.reviews.find((r) => r.isOwn);
    }

    get ratingBreakdown(): { stars: number; count: number; percentage: number }[] {
        return [5, 4, 3, 2, 1].map((stars) => {
            const count = this.reviews.filter((r) => Math.round(r.starReview) === stars).length;
            return {
                stars,
                count,
                percentage: this.reviews.length ? Math.round((count / this.reviews.length) * 100) : 0,
            };
        });
    }

    // ── Options and variants ───────────────────────────────────────────────────────────────────

    // Stock of the chosen variant; while the choice is incomplete, the product's total
    get currentStock(): number {
        return this.selectedVariant?.stock ?? this.product?.stock ?? 0;
    }

    get inventoryStatus(): InventoryStatus {
        return getInventoryStatus(this.currentStock);
    }

    get inventorySeverity(): InventorySeverity {
        return getInventorySeverity(this.currentStock);
    }

    // Chosen variant's image, else the chosen colour's, else the product's
    get displayImage(): string {
        if (!this.product) return "";
        return this.selectedVariant?.imageUrl ?? imageOfSelection(this.product.options, this.selection) ?? this.product.imageUrl;
    }

    // The chosen variant's price; before that "From $X" when the variants' prices differ
    get displayPrice(): { from: boolean; amount: number } {
        if (!this.product) return { from: false, amount: 0 };
        if (this.selectedVariant) return { from: false, amount: this.selectedVariant.price };
        const min = Number(this.product.finalPrice);
        return { from: Number(this.product.maxPrice ?? min) > min, amount: min };
    }

    get canAddToCart(): boolean {
        return !!this.product && this.product.isActive !== false && !!this.selectedVariant && this.selectedVariant.stock > 0;
    }

    get addToCartLabel(): string {
        if (!this.product) return "Add to Cart";
        const missing = firstMissingOption(this.product.options, this.selection);
        if (missing) return `Select ${missing.name.toLowerCase()}`;
        if (this.selectedVariant && this.selectedVariant.stock === 0) return "Sold out";
        return "Add to Cart";
    }

    chosenValue(option: productOption): string | null {
        return option.values.find((v) => v.id === this.selection[option.id])?.value ?? null;
    }

    valueStateOf(optionId: number, valueId: number): ValueState {
        return this.product ? valueState(this.product.options, this.product.variants, this.selection, optionId, valueId) : "unavailable";
    }

    selectValue(optionId: number, valueId: number | null) {
        if (!this.product || valueId === null) return;
        if (this.valueStateOf(optionId, valueId) === "unavailable") return;
        this.selection = choose(this.product.options, this.product.variants, this.selection, optionId, valueId);
        this.onSelectionChanged(true);
    }

    private onSelectionChanged(updateUrl: boolean) {
        if (!this.product) return;
        const { options, variants } = this.product;
        this.selectedVariant = findVariant(options, variants, this.selection);
        this.quantity = Math.max(1, Math.min(this.quantity, this.selectedVariant?.stock || 1));

        this.dropdownItems = {};
        for (const o of options.filter((x) => x.displayType === "dropdown")) {
            this.dropdownItems[o.id] = o.values.map((v) => {
                const state = valueState(options, variants, this.selection, o.id, v.id);
                return { label: state === "soldOut" ? `${v.value} (sold out)` : v.value, value: v.id, disabled: state === "unavailable" };
            });
        }

        // Keep the choice in the URL, so the page can be shared or reloaded on the same variant.
        // Location.replaceState, not router.navigate: a router navigation would scroll the page to the top
        // (scrollPositionRestoration: "top" in app.config.ts) on every click of a colour or size.
        if (updateUrl && options.length > 0) {
            const url = this.router.createUrlTree([], {
                relativeTo: this.route,
                queryParams: { variant: this.selectedVariant?.id ?? null },
                queryParamsHandling: "merge",
            });
            this.location.replaceState(this.router.serializeUrl(url));
        }
    }

    addToCart() {
        if (!this.canAddToCart || !this.selectedVariant) return;
        this.cartService
            .addToCart(this.selectedVariant.id, this.quantity, this.selectedVariant.stock, this.loggedUser.id === NO_USER.id)
            .pipe(take(1))
            .subscribe();
    }

    submitReview() {
        if (this.reviewForm.invalid || this.submittingReview) return;
        const { starReview, reviewText } = this.reviewForm.value;
        this.submittingReview = true;

        const obs = this.hasReviewed
            ? this.reviewService.updateReview(this.myReview!.id, starReview!, reviewText || null)
            : this.reviewService.createReview(this.product!.id, starReview!, reviewText || null);

        obs.pipe(take(1)).subscribe({
            next: () => {
                this.toastService.show(
                    this.hasReviewed ? "Review updated!" : "Review submitted!",
                    "success",
                );
                this.editingReview = false;
                this.submittingReview = false;
                this.loadReviews(this.product!.id);
            },
            error: (err) => {
                this.toastService.show(err.error?.message ?? "Failed to submit review", "warn");
                this.submittingReview = false;
            },
        });
    }

    onImageError(event: Event) {
        (event.target as HTMLImageElement).src = "https://placehold.co/400x300?text=No+Image";
    }

    ngOnDestroy() {
        this.destroy$.next();
    }
}
