import { Component, OnInit } from "@angular/core";
import { RouterOutlet } from "@angular/router";
import { ToastModule } from "primeng/toast";
import { ToastService } from "./shared/services/toast.service";
import { AuthService } from "./auth/services/auth.service";
import { CartService } from "./storefront/services/cart.service";
import { concatMap, of, take, tap } from "rxjs";
import { UserRoles } from "./auth/models/auth.models";

@Component({
    selector: "app-root",
    imports: [RouterOutlet, ToastModule],
    providers: [ToastService],
    templateUrl: "./app.component.html",
    styleUrl: "./app.component.scss",
    standalone: true,
})
export class AppComponent implements OnInit {
    title = "FE";

    constructor(private authService: AuthService, private toastService: ToastService, private cartService: CartService) {}
    ngOnInit(): void {
        const checkJWT = this.authService.checkJWT();
        if (checkJWT[0] && !checkJWT[1]) {
            this.authService.loggedUserSubject
                .pipe(
                    take(1),
                    concatMap((res) => {
                        if (res.role !== UserRoles.Admin) {
                            // Retry a guest-cart merge that failed at login (the guest cart is kept until it succeeds)
                            return this.cartService.mergeGuestCart().pipe(
                                tap((merge) => {
                                    if (merge && merge !== "failed") this.toastService.show(merge.message, "info");
                                }),
                                concatMap(() => this.cartService.getCartProducts())
                            );
                        }
                        return of({ items: [], totalPrice: 0 });
                    })
                )
                .pipe(take(1))
                .subscribe({
                    next: (res) => {
                        this.cartService.cartItemsSubject$.next(
                            res.items.reduce((acc, curr) => {
                                return acc + curr.quantity!;
                            }, 0)
                        );
                    },
                    // The toast comes from apiFailureInterceptor, the cart page's state from cartLoadError$
                    error: () => undefined,
                });
        } else {
            this.cartService.updateCartBadge();
        }
    }
}
