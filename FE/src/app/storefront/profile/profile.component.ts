import { Component, ElementRef, OnInit, ViewChild } from "@angular/core";
import { CommonModule } from "@angular/common";
import { Router } from "@angular/router";
import { AbstractControl, FormControl, FormGroup, ReactiveFormsModule, ValidationErrors, Validators } from "@angular/forms";
import { AccordionModule } from "primeng/accordion";
import { TableModule } from "primeng/table";
import { TagModule } from "primeng/tag";
import { SkeletonModule } from "primeng/skeleton";
import { TabsModule } from "primeng/tabs";
import { ButtonModule } from "primeng/button";
import { ConfirmDialogModule } from "primeng/confirmdialog";
import { FloatLabelModule } from "primeng/floatlabel";
import { PasswordModule } from "primeng/password";
import { TooltipModule } from "primeng/tooltip";
import { ConfirmationService } from "primeng/api";
import { Order, ORDER_STATUS_LABEL, ORDER_STATUS_SEVERITY, ORDER_STATUS_TOOLTIP, OrderStatus } from "../models/order.models";
import { OrderService } from "../services/order.service";
import { address } from "../models/address.models";
import { AddressService } from "../services/address.service";
import { AuthService } from "../../auth/services/auth.service";
import { CartService } from "../services/cart.service";
import { ToastService } from "../../shared/services/toast.service";
import { CreateAddressComponent } from "../create-address/create-address.component";
import { MyDiscountsComponent } from "../my-discounts/my-discounts.component";
import { concatMap, map, take } from "rxjs";
import { LoadErrorComponent } from "../../shared/components/load-error/load-error.component";
import { failureText } from "../../shared/errors/failure";

@Component({
    selector: "app-profile",
    imports: [
        CommonModule,
        ReactiveFormsModule,
        AccordionModule,
        TableModule,
        TagModule,
        SkeletonModule,
        TabsModule,
        ButtonModule,
        ConfirmDialogModule,
        FloatLabelModule,
        PasswordModule,
        TooltipModule,
        CreateAddressComponent,
        MyDiscountsComponent,
        LoadErrorComponent,
    ],
    providers: [ConfirmationService],
    templateUrl: "./profile.component.html",
    styleUrl: "./profile.component.scss",
    standalone: true,
})
export class ProfileComponent implements OnInit {
    public orders: Order[] = [];
    public addresses: address[] = [];
    public isLoading = true;
    public addressesLoading = true;
    public ordersError: string | null = null;
    public addressesError: string | null = null;
    public reOrderingId: number | null = null;
    public isSettingDefaultId: number | null = null;

    @ViewChild("passwordSubmitBtn", { read: ElementRef }) passwordSubmitBtn?: ElementRef<HTMLElement>;

    public submittingPassword = false;
    public passwordForm = new FormGroup(
        {
            currentPassword: new FormControl("", [Validators.required]),
            newPassword: new FormControl("", [
                Validators.required,
                Validators.pattern(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[!@#$%^&*])[A-Za-z\d!@#$%^&*]{8,}$/),
            ]),
            confirmPassword: new FormControl("", [Validators.required]),
        },
        { validators: this.passwordsMatchValidator },
    );

    private passwordsMatchValidator(group: AbstractControl): ValidationErrors | null {
        const newPw = group.get("newPassword")?.value;
        const confirm = group.get("confirmPassword")?.value;
        return newPw && confirm && newPw !== confirm ? { passwordsMismatch: true } : null;
    }

    constructor(
        private orderService: OrderService,
        private addressService: AddressService,
        private authService: AuthService,
        private cartService: CartService,
        private toastService: ToastService,
        private confirmationService: ConfirmationService,
        private router: Router,
    ) {}

    ngOnInit(): void {
        this.fetchOrders();
        this.fetchAddresses();
    }

    fetchOrders() {
        this.isLoading = true;
        this.ordersError = null;
        this.orderService
            .getOrders()
            .pipe(take(1))
            .subscribe({
                next: (orders) => {
                    this.orders = orders;
                    this.isLoading = false;
                },
                error: (err) => {
                    this.isLoading = false;
                    this.ordersError = failureText(err);
                },
            });
    }

    fetchAddresses() {
        this.addressesLoading = true;
        this.addressesError = null;
        this.addressService
            .getAddresses()
            .pipe(take(1))
            .subscribe({
                next: (res) => {
                    this.addresses = res;
                    this.addressesLoading = false;
                },
                error: (err) => {
                    this.addressesLoading = false;
                    this.addressesError = failureText(err);
                },
            });
    }

    onAddressCreated() {
        this.fetchAddresses();
    }

    confirmDeleteAddress(id: number) {
        this.confirmationService.confirm({
            message: "Are you sure you want to delete this address?",
            header: "Delete Address",
            icon: "pi pi-exclamation-triangle",
            rejectButtonProps: { label: "Cancel", severity: "secondary", outlined: true },
            acceptButtonProps: { label: "Delete", severity: "danger" },
            accept: () => this.deleteAddress(id),
        });
    }

    deleteAddress(id: number) {
        this.addressService
            .deleteAddress(id)
            .pipe(take(1))
            .subscribe({
                next: () => {
                    this.addresses = this.addresses.filter((a) => a.id !== id);
                    this.toastService.show("Address deleted.", "success");
                },
                error: (err) => this.toastService.show(err.error?.message ?? "Failed to delete address", "warn"),
            });
    }

    setDefaultAddress(id: number) {
        this.isSettingDefaultId = id;
        this.addressService
            .setDefaultAddress(id)
            .pipe(take(1))
            .subscribe({
                next: () => {
                    this.addresses = this.addresses.map((a) => ({ ...a, isDefault: a.id === id }));
                    this.toastService.show("Default address updated.", "success");
                    this.isSettingDefaultId = null;
                },
                error: (err) => {
                    this.toastService.show(err.error?.message ?? "Failed to update default address", "warn");
                    this.isSettingDefaultId = null;
                },
            });
    }

    // Puts the order's items (the same sizes/colours) back in the cart. The backend adds what is still
    // available, up to the stock, and reports the rest.
    reOrder(order: Order) {
        if (this.reOrderingId !== null) return;
        this.reOrderingId = order.id;

        this.cartService
            .reorder(order.id)
            .pipe(
                take(1),
                concatMap((report) => this.cartService.getCartProducts().pipe(map((cart) => ({ report, cart })))),
            )
            .subscribe({
                next: ({ report, cart }) => {
                    this.cartService.cartItemsSubject$.next(cart.items.reduce((acc, i) => acc + (i.quantity ?? 0), 0));
                    const complete = report.adjusted.length === 0 && report.skipped.length === 0;
                    this.toastService.show(report.message, complete ? "success" : "warn");
                    this.reOrderingId = null;
                },
                error: (err) => {
                    this.toastService.show(err.error?.message ?? "Failed to add the items to your cart", "warn");
                    this.reOrderingId = null;
                },
            });
    }

    get paidOrders(): Order[] {
        return this.orders.filter((o) => o.status >= 1 && o.status <= 3);
    }

    get totalSpent(): number {
        return this.paidOrders.reduce((acc, o) => acc + Number(o.totalAmount), 0);
    }

    get averageOrderValue(): number {
        return this.paidOrders.length ? this.totalSpent / this.paidOrders.length : 0;
    }

    // Opens the product page on the bought size/colour (if it is still sold)
    navigateToProduct(productId: number, variantId?: number) {
        this.router.navigate(["/vendo/product", productId], variantId ? { queryParams: { variant: variantId } } : {});
    }

    reviewProduct(productId: number) {
        this.router.navigate(["/vendo/product", productId], { queryParams: { tab: "reviews" } });
    }

    onImageError(event: Event) {
        (event.target as HTMLImageElement).src = "https://placehold.co/400x300?text=No+Image";
    }

    confirmChangePassword() {
        if (this.passwordForm.invalid || this.submittingPassword) return;
        this.confirmationService.confirm({
            message: "Are you sure you want to change your password?",
            header: "Change Password",
            icon: "pi pi-lock",
            rejectButtonProps: { label: "Cancel", severity: "secondary", outlined: true },
            acceptButtonProps: { label: "Confirm", severity: "danger" },
            accept: () => this.changePassword(),
        });
    }

    changePassword() {
        if (this.passwordForm.invalid || this.submittingPassword) return;
        const { currentPassword, newPassword } = this.passwordForm.value;
        this.submittingPassword = true;
        this.authService
            .changePassword(currentPassword!, newPassword!)
            .pipe(take(1))
            .subscribe({
                next: () => {
                    this.toastService.show("Password updated successfully.", "success");
                    this.passwordForm.reset();
                    this.submittingPassword = false;
                },
                error: (err) => {
                    this.toastService.show(err.error?.message ?? "Failed to update password", "warn");
                    this.submittingPassword = false;
                },
            });
    }

    onSecurityInputFocus() {
        if (!window.matchMedia("(max-width: 768px)").matches) return;
        // Wait for the mobile keyboard animation to start so the visual
        // viewport has shrunk before we compute the scroll position.
        setTimeout(() => {
            this.passwordSubmitBtn?.nativeElement.scrollIntoView({ behavior: "smooth", block: "end" });
        }, 300);
    }

    getStatusLabel(status: OrderStatus): string {
        return ORDER_STATUS_LABEL[status] ?? "Unknown";
    }

    getStatusSeverity(status: OrderStatus): "warn" | "info" | "secondary" | "success" | "danger" {
        return ORDER_STATUS_SEVERITY[status] ?? "secondary";
    }

    getStatusTooltip(status: OrderStatus): string {
        return ORDER_STATUS_TOOLTIP[status] ?? "";
    }
}
