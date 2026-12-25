import { Component, EventEmitter, inject, OnInit, OnDestroy, Output } from "@angular/core";
import { FormBuilder, FormGroup, ReactiveFormsModule, Validators } from "@angular/forms";
import { Router } from "@angular/router";
import { Button } from "primeng/button";
import { DialogModule } from "primeng/dialog";
import { DrawerModule } from "primeng/drawer";
import { ToastService } from "../../shared/services/toast.service";
import { AuthService } from "../services/auth.service";
import { FloatLabel } from "primeng/floatlabel";
import { InputTextModule } from "primeng/inputtext";
import { concatMap, of, Subject, take, takeUntil, tap } from "rxjs";
import { PasswordModule } from "primeng/password";
import { CartService } from "../../storefront/services/cart.service";
import { UserRoles } from "../models/auth.models";
import { BreakpointObserver } from "@angular/cdk/layout";

@Component({
    selector: "app-login",
    imports: [Button, DialogModule, DrawerModule, ReactiveFormsModule, FloatLabel, InputTextModule, PasswordModule],
    providers: [ToastService],
    templateUrl: "./login.component.html",
    styleUrl: "./login.component.scss",
    standalone: true,
})
export class LoginComponent implements OnInit, OnDestroy {
    private formBuilder = inject(FormBuilder);
    private destroy$ = new Subject<void>();

    @Output() loginSuccess = new EventEmitter<void>();

    public visible = false;
    public isLoading = false;
    public isMobile = typeof window !== "undefined" && window.innerWidth <= 768;

    public loginForm: FormGroup = this.formBuilder.group({
        email: ["", Validators.required],
        password: ["", Validators.required],
    });

    constructor(
        private authService: AuthService,
        private toastService: ToastService,
        private cartService: CartService,
        private breakpointObserver: BreakpointObserver,
        private router: Router,
    ) {}

    ngOnInit() {
        this.breakpointObserver
            .observe(["(max-width: 768px)"])
            .pipe(takeUntil(this.destroy$))
            .subscribe((result) => (this.isMobile = result.matches));
    }

    onHideDialog() {
        this.loginForm.reset();
        this.isLoading = false;
    }

    onFormSubmit() {
        if (this.isLoading) return;
        this.isLoading = true;
        this.authService
            .login({
                email: this.loginForm.controls["email"].value,
                password: this.loginForm.controls["password"].value,
            })
            .pipe(
                take(1),
                tap((res) => {
                    this.visible = false;
                    this.loginSuccess.emit();
                    this.toastService.show("Successful login", "success");
                    if (res.role === UserRoles.Admin) {
                        this.router.navigate(['/admin/dashboard']);
                    }
                }),
                concatMap((res) => {
                    // Admins have no cart: their guest cart stays in localStorage untouched.
                    if (res.role !== UserRoles.User) return of(null);

                    // The guest cart is only removed once the server has merged it. A failed merge
                    // is not a failed login: keep the guest cart and retry on the next app start.
                    return this.cartService.mergeGuestCart().pipe(
                        tap((merge) => {
                            if (merge === "failed") {
                                this.toastService.show("We couldn't move your saved cart yet. We'll try again automatically.", "info");
                            } else if (merge) {
                                const partial = merge.adjusted.length > 0 || merge.skipped.length > 0;
                                this.toastService.show(merge.message, partial ? "warn" : "info");
                            }
                        }),
                        concatMap(() => this.cartService.getCartProducts())
                    );
                })
            )
            .subscribe(
                (res) => {
                    if (res) {
                        this.cartService.cartItemsSubject$.next(
                            res.items.reduce((acc, curr) => acc + curr.quantity!, 0)
                        );
                        this.cartService.setTotals(res.totals);
                        this.cartService.cartSynced$.next(res);
                    }
                    this.isLoading = false;
                },
                (error) => {
                    this.toastService.show(error.error.message, error.error.typeOfToast ?? "error");
                    this.isLoading = false;
                }
            );
    }

    ngOnDestroy() {
        this.destroy$.next();
    }
}
