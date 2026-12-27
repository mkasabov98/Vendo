import { Component, OnDestroy, OnInit } from "@angular/core";
import { Router } from "@angular/router";
import { TableModule } from "primeng/table";
import { AuthService } from "../../auth/services/auth.service";
import { ToastService } from "../../shared/services/toast.service";
import { map, Subject, take, takeUntil } from "rxjs";
import { loggedUser, UserRoles } from "../../auth/models/auth.models";
import { NO_USER } from "../../shared/constants/constants";
import { CartService } from "../services/cart.service";
import { ConfirmDialogModule } from "primeng/confirmdialog";
import { DrawerModule } from "primeng/drawer";
import { ConfirmationService } from "primeng/api";
import { ButtonModule } from "primeng/button";
import { cartDiscount, cartProduct, cartTotals } from "../models/cart.models";
import { guestCartTotals } from "../services/guest-cart-totals";
import { discountSummaryLabel } from "../../shared/utils/discount.utils";
import { ProductsService } from "../services/products.service";
import { TagModule } from "primeng/tag";
import { TooltipModule } from "primeng/tooltip";
import { getInventoryStatus, getInventorySeverity } from "../../shared/utils/stock.utils";
import { BreakpointObserver } from "@angular/cdk/layout";
import { LoadErrorComponent } from "../../shared/components/load-error/load-error.component";
import { failureText } from "../../shared/errors/failure";

@Component({
    selector: "app-cart-table",
    imports: [TableModule, ConfirmDialogModule, DrawerModule, ButtonModule, TagModule, TooltipModule, LoadErrorComponent],
    providers: [ConfirmationService],
    templateUrl: "./cart-table.component.html",
    styleUrl: "./cart-table.component.scss",
    standalone: true,
})
export class CartTableComponent implements OnInit, OnDestroy {
    private destroy$ = new Subject<void>();

    public products: cartProduct[] = [];
    public discount: cartDiscount | null = null;
    public readonly summaryLabel = discountSummaryLabel;

    public loggedUser: loggedUser = NO_USER;
    public readonly NO_USER = NO_USER;
    public isMobile = false;
    public loadError: string | null = null;
    public mobileConfirmVisible = false;
    private pendingRemoveProductId: number | null = null;

    // Subtotal / discount / total shown in the footer. Logged in: from the backend (same calculation
    // as checkout). Guest: guestCartTotals() (no discounts for guests).
    public totals: cartTotals | null = null;

    get hasUnavailableItems(): boolean {
        return this.products.some(p => !p.isActive);
    }

    get unavailableCount(): number {
        return this.products.filter(p => !p.isActive).length;
    }

    constructor(private authService: AuthService, private toastService: ToastService, private cartService: CartService, private confirmationService: ConfirmationService, private productsService: ProductsService, private router: Router, private breakpointObserver: BreakpointObserver) {}

    ngOnInit(): void {
        this.breakpointObserver
            .observe(['(max-width: 768px)'])
            .pipe(takeUntil(this.destroy$))
            .subscribe(result => this.isMobile = result.matches);

        this.authService.loggedUserSubject.pipe(takeUntil(this.destroy$)).subscribe((res) => {
            this.loggedUser = res;
            if (res.role !== UserRoles.Admin) {
                this.fetchCartProducts();
            }
        });

        this.cartService.cartItemsSubject$.pipe(takeUntil(this.destroy$)).subscribe((count) => {
            if (count === 0) {
                this.products = [];
                this.cartService.unavailableItems$.next(false);
            }
        });

        this.cartService.discountSubject$.pipe(takeUntil(this.destroy$)).subscribe((discount) => {
            this.discount = discount;
        });

        this.cartService.totals$.pipe(takeUntil(this.destroy$)).subscribe((totals) => {
            this.totals = totals;
        });

        this.cartService.cartSynced$.pipe(takeUntil(this.destroy$)).subscribe((data) => {
            this.loadError = null;
            this.products = data.items.map((x) => ({
                ...x,
                inventoryStatus: getInventoryStatus(x.stock),
                severityStatus: getInventorySeverity(x.stock),
            }));
            if (data.discount) {
                this.cartService.discountSubject$.next(data.discount);
            }
            this.cartService.unavailableItems$.next(this.hasUnavailableItems);
        });
    }

    fetchCartProducts() {
        this.loadError = null;
        if (this.loggedUser.id === -1) {
            const products: { productId: number; productQuantity: number }[] = JSON.parse(localStorage.getItem("localCart") || "[]");
            this.productsService
                .getSpecificProducts(products.map((x) => x.productId))
                .pipe(
                    take(1),
                    map(({ items, totalPrice }) => {
                        return {
                            items: items.map((x) => {
                                return {
                                    ...x,
                                    quantity: products.find((y) => y.productId === x.productId)?.productQuantity,
                                    inventoryStatus: getInventoryStatus(x.stock),
                                    severityStatus: getInventorySeverity(x.stock),
                                };
                            }),
                            totalPrice,
                        };
                    })
                )
                .subscribe(
                    (res) => {
                        this.products = res.items;
                        this.cartService.setTotals(guestCartTotals(this.products));
                        this.cartService.unavailableItems$.next(this.hasUnavailableItems);
                    },
                    (err) => {
                        this.loadError = failureText(err);
                        this.toastService.show(err.error.message, "warn");
                    }
                );
        } else {
            this.cartService
                .getCartProducts()
                .pipe(
                    take(1),
                    map(({ items, totalPrice, totals }) => {
                        return {
                            items: items.map((x) => {
                                return {
                                    ...x,
                                    inventoryStatus: getInventoryStatus(x.stock),
                                    severityStatus: getInventorySeverity(x.stock),
                                };
                            }),
                            totalPrice,
                            totals,
                        };
                    })
                )
                .subscribe(
                    (res) => {
                        this.products = res.items;
                        this.cartService.setTotals(res.totals);
                        this.cartService.unavailableItems$.next(this.hasUnavailableItems);
                    },
                    (err) => {
                        this.loadError = failureText(err);
                        this.toastService.show(err.error.message, "warn");
                    }
                );
        }
    }

    handleAction(productId: number, quantity: number, actionType: "increment" | "decrement") {
        if (actionType === "decrement") {
            if (quantity === 1) this.openConfirmDialog(productId, quantity);
            else this.updateProductQuantity(productId, quantity - 1);
        } else {
            const product = this.products.find((x) => x.productId === productId);
            if (product && quantity >= product.stock) {
                this.toastService.show(`Only ${product.stock} unit(s) of this item are available`, "warn");
                return;
            }
            this.updateProductQuantity(productId, quantity + 1);
        }
    }

    updateProductQuantity(productId: number, quantity: number) {
        if (this.loggedUser.id === -1) {
            this.cartService.updateLocalCart(productId, quantity);
            this.updateCart(productId, quantity);
            this.toastService.show("Temporary cart updated. Your personal cart will be updated once you log in.");
        } else {
            this.cartService
                .addProductToCart(productId, quantity)
                .pipe(take(1))
                .subscribe(
                    (res) => {
                        this.updateCart(productId, quantity);
                        this.cartService.refreshTotals();
                        this.toastService.show("Cart has been updated.", "success");
                    },
                    (error) => {
                        this.toastService.show(error.error.message, "warn");
                    }
                );
        }
    }

    updateCart(productId: number, quantity: number) {
        const productIndex = this.products.findIndex((x) => x.productId === productId);
        if (quantity === 0) {
            this.products.splice(productIndex, 1);
        } else {
            this.products[productIndex].quantity = quantity;
        }

        this.cartService.cartItemsSubject$.next(this.products.reduce((acc, curr) => acc + curr.quantity!, 0));
        this.cartService.unavailableItems$.next(this.hasUnavailableItems);
        if (this.loggedUser.id === -1) this.cartService.setTotals(guestCartTotals(this.products));
    }

    openConfirmDialog(productId: number, prevQuantity: number) {
        if (this.isMobile) {
            this.pendingRemoveProductId = productId;
            this.mobileConfirmVisible = true;
            return;
        }
        this.confirmationService.confirm({
            message: "Are you sure you want to remove the product from your cart?",
            header: "Remove product",
            closable: true,
            closeOnEscape: true,
            icon: "pi pi-exclamation-triangle",
            rejectButtonProps: {
                label: "don't remove",
                severity: "secondary",
                outlined: true,
            },
            acceptButtonProps: {
                label: "remove",
            },
            accept: () => {
                this.updateProductQuantity(productId, 0);
            },
            reject: () => {
                this.updateCart(productId, prevQuantity);
            },
        });
    }

    confirmMobileRemove() {
        if (this.pendingRemoveProductId !== null) {
            this.updateProductQuantity(this.pendingRemoveProductId, 0);
        }
        this.mobileConfirmVisible = false;
        this.pendingRemoveProductId = null;
    }

    cancelMobileRemove() {
        this.mobileConfirmVisible = false;
        this.pendingRemoveProductId = null;
    }

    removeUnavailable(productId: number) {
        this.updateProductQuantity(productId, 0);
    }

    scrollToCheckout() {
        document.getElementById('checkout-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    navigateToProduct(productId: number) {
        this.router.navigate(["/vendo/product", productId]);
    }

    onImageError(event: Event) {
        (event.target as HTMLImageElement).src =
            "https://placehold.co/400x300?text=No+Image";
    }

    ngOnDestroy(): void {
        this.destroy$.next();
    }
}
