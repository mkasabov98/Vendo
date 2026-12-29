import { Component, ElementRef, OnDestroy, OnInit, ViewChild } from "@angular/core";
import { CommonModule, Location } from "@angular/common";
import { ActivatedRoute, Router, RouterModule } from "@angular/router";
import { FormsModule } from "@angular/forms";
import { Subject, take, takeUntil } from "rxjs";

import { ButtonModule } from "primeng/button";
import { ImageModule } from "primeng/image";
import { SkeletonModule } from "primeng/skeleton";
import { BreadcrumbModule } from "primeng/breadcrumb";
import { InputNumberModule } from "primeng/inputnumber";
import { SelectModule } from "primeng/select";
import { TooltipModule } from "primeng/tooltip";
import { SizeGuideDialogComponent } from "../size-guide-dialog/size-guide-dialog.component";
import { MenuItem } from "primeng/api";

import { ProductsService } from "../services/products.service";
import { CartService } from "../services/cart.service";
import { AuthService } from "../../auth/services/auth.service";
import { ToastService } from "../../shared/services/toast.service";
import { cardProduct, productDetail, productOption, productVariant, sortByOptions } from "../models/products.models";
import { ProductCardComponent } from "../product-card/product-card.component";
import { ProductReviewsComponent } from "../product-reviews/product-reviews.component";
import { usePlaceholder } from "../../shared/utils/placeholder-image";
import { loggedUser, UserRoles } from "../../auth/models/auth.models";
import { NO_USER } from "../../shared/constants/constants";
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
        FormsModule,
        ButtonModule,
        ImageModule,
        SkeletonModule,
        BreadcrumbModule,
        InputNumberModule,
        SelectModule,
        TooltipModule,
        SizeGuideDialogComponent,
        ProductCardComponent,
        ProductReviewsComponent,
    ],
    templateUrl: "./product-page.component.html",
    styleUrl: "./product-page.component.scss",
})
export class ProductPageComponent implements OnInit, OnDestroy {
    private destroy$ = new Subject<void>();

    public product: productDetail | null = null;
    public loadingProduct = true;
    public productUnavailable = false;
    public loadError: string | null = null;

    public loggedUser: loggedUser = NO_USER;
    public readonly NO_USER = NO_USER;
    public UserRoles = UserRoles;
    public quantity = 1;
    private scrollToReviewsOnLoad = false; // ?tab=reviews (profile: "Write a review")

    // Page redesign: the option the customer must still choose (after "Add to cart" without a choice),
    // the value under the pointer (its name next to the option label), a picked gallery image,
    // "More from <category>" and the phone's sticky add-to-cart bar.
    public attentionOptionId: number | null = null;
    public previewValue: Record<number, string | null> = {};
    public imageOverride: string | null = null;
    public related: cardProduct[] = [];
    public showStickyBar = false;
    private addObserver: IntersectionObserver | null = null;

    // The main add-to-cart row: the sticky bar shows while it is out of view (phones)
    @ViewChild("reviewsCmp") reviewsSection?: ProductReviewsComponent;

    @ViewChild("addRow") set addRow(el: ElementRef<HTMLElement> | undefined) {
        this.addObserver?.disconnect();
        this.addObserver = null;
        if (!el || typeof IntersectionObserver === "undefined") return;
        // Shown whenever the main button is off screen (below the first screen on phones, or scrolled past);
        // hidden while it is visible, so there are never two buttons in view. CSS shows the bar on phones only.
        this.addObserver = new IntersectionObserver(([entry]) => (this.showStickyBar = !entry.isIntersecting));
        this.addObserver.observe(el.nativeElement);
    }

    // The customer's choice of options and the variant it points to (always set for a product without options)
    public selection: Selection = {};
    public selectedVariant: productVariant | null = null;
    // Items of the "dropdown" options, rebuilt when the selection changes (not on every change detection)
    public dropdownItems: Record<number, { label: string; value: number; disabled: boolean }[]> = {};

    public breadcrumbHome: MenuItem = { icon: "pi pi-home", routerLink: "/vendo" };
    public breadcrumbItems: MenuItem[] = [];

    constructor(
        private route: ActivatedRoute,
        private router: Router,
        private productsService: ProductsService,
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
            this.loadProduct(id); // the reviews section loads the reviews of the product it gets
        });

        // Reviews are a section now (no tabs): ?tab=reviews scrolls to it once the page is there
        this.scrollToReviewsOnLoad = this.route.snapshot.queryParams["tab"] === "reviews";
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
                    this.attentionOptionId = null;
                    this.previewValue = {};
                    this.imageOverride = null;
                    this.loadRelated(product);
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
                    if (this.scrollToReviewsOnLoad) {
                        this.scrollToReviewsOnLoad = false;
                        setTimeout(() => this.scrollToReviews(), 300);
                    }
                },
                error: (err) => {
                    this.loadingProduct = false;
                    // Only these say the product is gone (404, or an id that cannot exist)
                    if (err.status === 404 || err.status === 400) this.productUnavailable = true;
                    else this.loadError = failureText(err);
                },
            });
    }

    // "More from <category>": popular products of the same category (the listing endpoint), without this one
    private loadRelated(product: productDetail) {
        this.related = [];
        this.productsService
            .getProducts({ categories: [product.ProductCategory.id], itemsPerPage: 5, pageNumber: 0, sortBy: sortByOptions.REVIEW })
            .pipe(take(1))
            .subscribe({
                next: (res) => (this.related = res.data.filter((p) => p.id !== product.id).slice(0, 4)),
                error: () => (this.related = []), // optional block: no error message
            });
    }

    scrollToReviews() {
        document.getElementById("reviews")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }

    retry() {
        const id = parseInt(this.route.snapshot.params["id"], 10);
        this.loadProduct(id);
        this.reviewsSection?.reload();
    }

    navigateToCategory() {
        if (!this.product) return;
        this.productsService.filtersSubject.next({
            categories: [this.product.ProductCategory.id],
            sortBy: undefined,
            searchString: "",
            options: {},
        });
        this.router.navigate(["/vendo"]);
    }

    // ── Options and variants ───────────────────────────────────────────────────────────────────

    // Stock of the chosen variant; while the choice is incomplete, the product's total
    get currentStock(): number {
        return this.selectedVariant?.stock ?? this.product?.stock ?? 0;
    }

    // One stock message for what the customer is looking at (replaces the image badge and the status tag)
    get stockLine(): { text: string; tone: "ok" | "warn" | "danger" | "muted" } {
        const p = this.product;
        if (!p) return { text: "", tone: "muted" };
        if (p.stock === 0 || p.isActive === false) return { text: "Sold out", tone: "danger" };
        const missing = firstMissingOption(p.options, this.selection);
        if (missing) return { text: `Choose a ${missing.name.toLowerCase()} to see availability`, tone: "muted" };
        const v = this.selectedVariant;
        const where = p.hasOptions && v?.label ? ` in ${v.label}` : "";
        if (!v || v.stock === 0) return { text: `Sold out${where}`, tone: "danger" };
        if (v.stock < 10) return { text: `Only ${v.stock} left${where}`, tone: "warn" };
        return { text: "In stock", tone: "ok" };
    }

    // The picked thumbnail, else the chosen variant's image, else the chosen colour's, else the product's
    get displayImage(): string {
        if (!this.product) return "";
        return this.imageOverride ?? this.selectedVariant?.imageUrl ?? imageOfSelection(this.product.options, this.selection) ?? this.product.imageUrl;
    }

    // Thumbnails: the product image and the images of colour values (shown when there is more than one)
    get gallery(): { url: string; label: string; optionId: number | null; valueId: number | null }[] {
        if (!this.product) return [];
        const items = [{ url: this.product.imageUrl, label: this.product.name, optionId: null as number | null, valueId: null as number | null }];
        for (const o of this.product.options) {
            for (const v of o.values) {
                if (v.imageUrl && !items.some((i) => i.url === v.imageUrl)) items.push({ url: v.imageUrl, label: v.value, optionId: o.id, valueId: v.id });
            }
        }
        return items.length > 1 ? items : [];
    }

    // A colour thumbnail chooses that colour; the product thumbnail just shows the product image
    pickImage(item: { url: string; optionId: number | null; valueId: number | null }) {
        if (item.optionId !== null && item.valueId !== null && this.valueStateOf(item.optionId, item.valueId) !== "unavailable") {
            this.selectValue(item.optionId, item.valueId);
            this.imageOverride = null;
        } else {
            this.imageOverride = item.url;
        }
    }

    // The name next to an option's label: the value under the pointer, else the chosen one
    shownValue(option: productOption): string | null {
        return this.previewValue[option.id] ?? this.chosenValue(option);
    }

    // The chosen variant's price; before that "From $X" when the variants' prices differ
    get displayPrice(): { from: boolean; amount: number } {
        if (!this.product) return { from: false, amount: 0 };
        if (this.selectedVariant) return { from: false, amount: this.selectedVariant.price };
        const min = Number(this.product.finalPrice);
        return { from: Number(this.product.maxPrice ?? min) > min, amount: min };
    }

    // The main button stays usable while options are missing: a click then points at the first missing one
    get addDisabled(): boolean {
        const p = this.product;
        if (!p || p.isActive === false || p.stock === 0) return true;
        return !!this.selectedVariant && this.selectedVariant.stock === 0;
    }

    get canAddToCart(): boolean {
        return !!this.product && this.product.isActive !== false && !!this.selectedVariant && this.selectedVariant.stock > 0;
    }

    get addToCartLabel(): string {
        if (!this.product) return "Add to Cart";
        const missing = firstMissingOption(this.product.options, this.selection);
        if (this.product.stock === 0 || (!missing && this.selectedVariant?.stock === 0)) return "Sold out";
        return "Add to cart";
    }

    // ── Size guide (PART2 Phase 3) ─────────────────────────────────────────────────────────────

    sizeGuideOpen = false;

    // The link is shown next to an option named "Size" (any case)
    isSizeOption(option: productOption): boolean {
        return option.name.trim().toLowerCase() === "size";
    }

    // The size the customer has chosen (the size guide highlights its row)
    get chosenSize(): string | null {
        const size = this.product?.options.find((o) => this.isSizeOption(o));
        return size ? this.chosenValue(size) : null;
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
        this.imageOverride = null;
        if (this.attentionOptionId === optionId) this.attentionOptionId = null;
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

    // "Add to cart" (main button and the phone bar): with an option missing, scroll to it, mark it and focus
    // its first choosable value instead of doing nothing
    onAddClick() {
        if (!this.product || this.addDisabled) return;
        const missing = firstMissingOption(this.product.options, this.selection);
        if (missing) {
            this.attentionOptionId = missing.id;
            const group = document.getElementById(`option-${missing.id}`);
            group?.scrollIntoView({ behavior: "smooth", block: "center" });
            group?.querySelector<HTMLElement>("button:not([disabled]), .p-select")?.focus({ preventScroll: true });
            return;
        }
        this.addToCart();
    }

    addToCart() {
        if (!this.canAddToCart || !this.selectedVariant) return;
        this.cartService
            .addToCart(this.selectedVariant.id, this.quantity, this.selectedVariant.stock, this.loggedUser.id === NO_USER.id)
            .pipe(take(1))
            .subscribe();
    }

    onImageError(event: Event) {
        usePlaceholder(event);
    }

    ngOnDestroy() {
        this.addObserver?.disconnect();
        this.destroy$.next();
    }
}
