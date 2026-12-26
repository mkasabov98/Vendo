import { Component, OnDestroy, OnInit, ViewChild } from "@angular/core";
import { CartTableComponent } from "../cart-table/cart-table.component";
import { ProcessOrderComponent } from "../process-order/process-order.component";
import { AuthService } from "../../auth/services/auth.service";
import { loggedUser, UserRoles } from "../../auth/models/auth.models";
import { NO_USER } from "../../shared/constants/constants";
import { Subject, takeUntil } from "rxjs";
import { CartService } from "../services/cart.service";
import { ButtonModule } from "primeng/button";
import { Router, RouterLink } from "@angular/router";
import { DiscountBoxComponent } from "../discount-box/discount-box.component";
import { LoginComponent } from "../../auth/login/login.component";
import { RegisterComponent } from "../../auth/register/register.component";

@Component({
    selector: "app-cart",
    imports: [CartTableComponent, ProcessOrderComponent, ButtonModule, RouterLink, DiscountBoxComponent, LoginComponent, RegisterComponent],
    templateUrl: "./cart.component.html",
    styleUrl: "./cart.component.scss",
    standalone: true,
})
export class CartComponent implements OnInit, OnDestroy {
    private destroy$ = new Subject<void>();

    @ViewChild("guestLogin") guestLogin?: LoginComponent;

    public NO_USER = NO_USER;
    public loggedUser: loggedUser = NO_USER;
    public cartItems = 0;
    public showStepper = false;
    public paymentComplete = false;

    constructor(private authService: AuthService, private cartService: CartService, private router: Router) {}

    ngOnInit(): void {
        this.authService.loggedUserSubject.pipe(takeUntil(this.destroy$)).subscribe((res) => {
            this.loggedUser = res;
            if (res.role === UserRoles.Admin) {
                this.router.navigate(['/admin/dashboard']);
            }
        });
        this.cartService.cartItemsSubject$.subscribe((res) => {
            this.cartItems = res;
            this.showStepper = res > 0;
        });
    }

    // A guest entered a discount code: it is saved and applied right after login (login.component.ts)
    openLogin() {
        if (this.guestLogin) this.guestLogin.visible = true;
    }

    onPaymentComplete() {
        this.paymentComplete = true;
        localStorage.removeItem("localCart");
        this.cartService.cartItemsSubject$.next(0);
    }

    ngOnDestroy(): void {
        this.destroy$.next();
    }
}
