import { Component, OnDestroy, OnInit } from "@angular/core";
import { Router } from "@angular/router";
import { DecimalPipe } from "@angular/common";
import { TableModule } from "primeng/table";
import { AuthService } from "../../auth/services/auth.service";
import { ToastService } from "../../shared/services/toast.service";
import { Subject, take, takeUntil } from "rxjs";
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
    imports: [DecimalPipe, TableModule, ConfirmDialogModule, DrawerModule, ButtonModule, TagModule, TooltipModule, LoadErrorComponent],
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
    private pendingRemoveLine: cartProduct | null = null;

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
        if (this.loggedUser.id === NO_USER.id) {
            // Guest: the browser keeps variant ids and quantities; the rest comes from the backend
            const guestLines = this.cartService.readGuestCart();
            if (guestLines.length === 0) {
                this.products = [];
                this.cartService.setTotals(guestCartTotals([]));
                this.cartService.unavailableItems$.next(false);
                return;
            }
            this.productsService
                .getVariantsForCart(guestLines.map((l) => l.variantId))
                .pipe(take(1))
                .subscribe({
                    next: ({ items }) => {
                        this.products = items.map((x) => this.withStatus({ ...x, quantity: guestLines.find((l) => l.variantId === x.variantId)!.quantity }));
                        // Variants that no longer exist are dropped from the guest cart
                        if (items.length !== guestLines.length) {
                            this.cartService.writeGuestCart(this.products.map((p) => ({ variantId: p.variantId, quantity: p.quantity! })));
                            this.cartService.updateCartBadge();
                        }
                        this.cartService.setTotals(guestCartTotals(this.products));
                        this.cartService.unavailableItems$.next(this.hasUnavailableItems);
                    },
                    error: (err) => {
                        this.loadError = failureText(err);
                    },
                });
        } else {
            this.cartService
                .getCartProducts()
                .pipe(take(1))
                .subscribe({
                    next: (res) => {
                        this.products = res.items.map((x) => this.withStatus(x));
                        this.cartService.setTotals(res.totals);
                        this.cartService.unavailableItems$.next(this.hasUnavailableItems);
                    },
                    error: (err) => {
                        this.loadError = failureText(err);
                    },
                });
        }
    }

    private withStatus(line: cartProduct) {
        return { ...line, inventoryStatus: getInventoryStatus(line.stock), severityStatus: getInventorySeverity(line.stock) };
    }

    // A line is one variant: logged in it has its own id, in the guest cart the variant id identifies it
    private sameLine(a: cartProduct, b: cartProduct): boolean {
        return a.lineId !== null ? a.lineId === b.lineId : a.variantId === b.variantId;
    }

    displayName(line: cartProduct): string {
        return line.variantLabel ? `${line.name} (${line.variantLabel})` : line.name;
    }

    handleAction(line: cartProduct, actionType: "increment" | "decrement") {
        const quantity = line.quantity ?? 0;
        if (actionType === "decrement") {
            if (quantity === 1) this.openConfirmDialog(line);
            else this.updateProductQuantity(line, quantity - 1);
        } else {
            if (quantity >= line.stock) {
                this.toastService.show(`Only ${line.stock} unit(s) of ${this.displayName(line)} are available`, "warn");
                return;
            }
            this.updateProductQuantity(line, quantity + 1);
        }
    }

    updateProductQuantity(line: cartProduct, quantity: number) {
        if (this.loggedUser.id === NO_USER.id) {
            this.cartService.setGuestQuantity(line.variantId, quantity);
            this.updateCart(line, quantity);
            this.toastService.show("Temporary cart updated. Your personal cart will be updated once you log in.");
            return;
        }
        this.cartService
            .updateLine(line.lineId!, quantity)
            .pipe(take(1))
            .subscribe({
                next: () => {
                    this.updateCart(line, quantity);
                    this.cartService.refreshTotals();
                    this.toastService.show(quantity === 0 ? "Item removed from cart." : "Cart has been updated.", "success");
                },
                error: (error) => {
                    this.toastService.show(error.error?.message ?? "Failed to update the cart", "warn");
                },
            });
    }

    updateCart(line: cartProduct, quantity: number) {
        const index = this.products.findIndex((x) => this.sameLine(x, line));
        if (index === -1) return;
        if (quantity === 0) {
            this.products.splice(index, 1);
        } else {
            this.products[index].quantity = quantity;
        }
        this.products = [...this.products]; // p-table re-renders the rows

        this.cartService.cartItemsSubject$.next(this.products.reduce((acc, curr) => acc + curr.quantity!, 0));
        this.cartService.unavailableItems$.next(this.hasUnavailableItems);
        if (this.loggedUser.id === NO_USER.id) this.cartService.setTotals(guestCartTotals(this.products));
    }

    openConfirmDialog(line: cartProduct) {
        if (this.isMobile) {
            this.pendingRemoveLine = line;
            this.mobileConfirmVisible = true;
            return;
        }
        this.confirmationService.confirm({
            message: `Are you sure you want to remove ${this.displayName(line)} from your cart?`,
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
                this.updateProductQuantity(line, 0);
            },
        });
    }

    confirmMobileRemove() {
        if (this.pendingRemoveLine !== null) {
            this.updateProductQuantity(this.pendingRemoveLine, 0);
        }
        this.mobileConfirmVisible = false;
        this.pendingRemoveLine = null;
    }

    cancelMobileRemove() {
        this.mobileConfirmVisible = false;
        this.pendingRemoveLine = null;
    }

    removeUnavailable(line: cartProduct) {
        this.updateProductQuantity(line, 0);
    }

    scrollToCheckout() {
        document.getElementById('checkout-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    // Opens the product page on this line's variant (size/colour preselected)
    navigateToProduct(line: cartProduct) {
        this.router.navigate(["/vendo/product", line.productId], line.variantLabel ? { queryParams: { variant: line.variantId } } : {});
    }

    onImageError(event: Event) {
        (event.target as HTMLImageElement).src =
            "https://placehold.co/400x300?text=No+Image";
    }

    ngOnDestroy(): void {
        this.destroy$.next();
    }
}
