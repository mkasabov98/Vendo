import { HttpClient } from "@angular/common/http";
import { Injectable } from "@angular/core";
import {
    applyDiscountResponse,
    cartDiscount,
    cartTotals,
    getCartProductsResponse,
    mergeCartResponse,
    myDiscountsResponse,
    updateCartProductResponse,
} from "../models/cart.models";
import { environment } from "../../../environments/environment";
import { BehaviorSubject, catchError, EMPTY, map, Observable, of, Subject, tap } from "rxjs";
import { ToastService } from "../../shared/services/toast.service";

import { loadStripe, Stripe } from "@stripe/stripe-js";
import { failureText, quietly } from "../../shared/errors/failure";

@Injectable({
    providedIn: "root",
})
export class CartService {
    public cartItemsSubject$ = new BehaviorSubject<number>(0);
    // The code attached to the cart (applied or not, with the reason), always as the backend evaluated it
    public discountSubject$ = new BehaviorSubject<cartDiscount | null>(null);
    public unavailableItems$ = new BehaviorSubject<boolean>(false);
    public cartSynced$ = new Subject<getCartProductsResponse>();
    // Why the signed-in user's cart could not be loaded. While set, a count of 0 does not mean "empty".
    public cartLoadError$ = new BehaviorSubject<string | null>(null);
    private stripePromise: Promise<Stripe | null>;

    // Latest cart totals (subtotal / discount / total). For logged-in users they always come from
    // the backend, which uses the same calculation as checkout, so the UI never shows a total
    // that differs from the amount charged.
    private totalsSubject = new BehaviorSubject<cartTotals | null>(null);
    public readonly totals$ = this.totalsSubject.asObservable();

    constructor(private http: HttpClient, private toastService: ToastService) {
        this.stripePromise = loadStripe(environment.STRIPE_PUBLISHABLE_KEY);
    }

    public getStripe(): Promise<Stripe | null> {
        return this.stripePromise;
    }

    // expectedTotalCents: the total the customer was shown. If the backend computes a different amount
    // (e.g. the promotion ended meanwhile) it refuses with 409 instead of charging something else.
    public initiatePayment(addressId: number, expectedTotalCents: number): Observable<{ clientSecret: string; orderId: number; message: string }> {
        return this.http.post<{ clientSecret: string; orderId: number; message: string }>(
            `${environment.apiUrl}/cart/create-payment-intent`,
            { addressId, expectedTotalCents },
            { observe: "body" }
        );
    }

    public applyDiscountCode(code: string): Observable<applyDiscountResponse> {
        return this.http
            .post<applyDiscountResponse>(`${environment.apiUrl}/cart/discount`, { code }, { observe: "body" })
            .pipe(
                tap((res) => {
                    this.discountSubject$.next(res.discount ?? null);
                    this.setTotals(res.totals);
                })
            );
    }

    public removeDiscountCode(): Observable<{ message: string }> {
        return this.http.delete<{ message: string }>(`${environment.apiUrl}/cart/discount`, { observe: "body" });
    }

    public getMyDiscounts(): Observable<myDiscountsResponse> {
        return this.http.get<myDiscountsResponse>(`${environment.apiUrl}/discounts`, { observe: "body", context: quietly() }); // both callers handle it inline
    }

    // Guests can enter a code, but codes need an account: the code is kept for this browser tab and
    // applied right after login (see login.component.ts).
    private static readonly PENDING_CODE_KEY = "vendo.pendingCode";

    public setPendingCode(code: string): void {
        sessionStorage.setItem(CartService.PENDING_CODE_KEY, code);
    }

    public discardPendingCode(): void {
        sessionStorage.removeItem(CartService.PENDING_CODE_KEY);
    }

    // Applies the saved guest code (if any) and forgets it. Emits the result, null when there was no
    // code, or { error } with the backend's message (e.g. the code is not valid for this account).
    public applyPendingCode(): Observable<applyDiscountResponse | { error: string } | null> {
        const code = sessionStorage.getItem(CartService.PENDING_CODE_KEY);
        if (!code) return of(null);
        sessionStorage.removeItem(CartService.PENDING_CODE_KEY);
        return this.applyDiscountCode(code).pipe(
            catchError((err) => of({ error: err?.error?.message ?? `We couldn't apply ${code}.` }))
        );
    }

    public updateLocalCart(productId: number, quantity: number) {
        let localCart: { productId: number; productQuantity: number }[] = JSON.parse(localStorage.getItem("localCart") || "[]");
        if (!localCart) localCart = [];

        const productIndex = localCart.findIndex((x) => x.productId === productId);

        if (quantity === 0 && productIndex !== -1) {
            localCart.splice(productIndex, 1);
        } else if (quantity !== 0 && productIndex !== -1) {
            localCart[productIndex].productQuantity = quantity;
        } else if (quantity !== 0 && productIndex === -1) {
            localCart.push({ productId: productId, productQuantity: quantity });
        }

        localStorage.setItem("localCart", JSON.stringify(localCart));
    }

    public setTotals(totals: cartTotals | null | undefined): void {
        this.totalsSubject.next(totals ?? null);
    }

    // Re-reads the totals from the backend after anything that changes them
    // (quantity change, item removed, discount applied/removed).
    // The discount is refreshed too: a code can start or stop applying when the cart changes
    // (e.g. the minimum order is reached).
    public refreshTotals(): void {
        this.getCartProducts().subscribe({
            next: (res) => {
                this.setTotals(res.totals);
                this.discountSubject$.next(res.discount ?? null);
            },
            error: () => undefined, // keep the last known totals; the failing action already reported its error
        });
    }

    // Moves the guest cart (localStorage) into the logged-in user's cart. The guest cart is only
    // deleted after the server confirmed the merge; if the request fails it is kept and the merge
    // is retried on the next app start (see app.component.ts).
    // Emits the merge report, null when there was nothing to merge, or "failed".
    public mergeGuestCart(): Observable<mergeCartResponse | null | "failed"> {
        let guestCart: { productId: number; productQuantity: number }[] = [];
        try {
            guestCart = JSON.parse(localStorage.getItem("localCart") || "[]");
        } catch {
            localStorage.removeItem("localCart"); // unreadable, nothing to recover
        }
        if (!Array.isArray(guestCart) || guestCart.length === 0) {
            localStorage.removeItem("localCart");
            return of(null);
        }

        return this.updateCart(guestCart).pipe(
            tap(() => localStorage.removeItem("localCart")),
            catchError(() => of("failed" as const))
        );
    }

    public getCartProducts(): Observable<getCartProductsResponse> {
        return this.http.get<getCartProductsResponse>(`${environment.apiUrl}/cart`, { observe: "body" }).pipe(
            tap({
                next: () => this.cartLoadError$.next(null),
                error: (err) => this.cartLoadError$.next(failureText(err)),
            })
        );
    }

    public addProductToCart(productId: number, quantity: number, increment = false): Observable<updateCartProductResponse> {
        return this.http.patch<updateCartProductResponse>(
            `${environment.apiUrl}/cart/updateProduct`,
            { productId, quantity, increment },
            {
                observe: "body",
            }
        );
    }

    public updateCart(products: { productId: number; productQuantity: number }[]): Observable<mergeCartResponse> {
        return this.http.patch<mergeCartResponse>(`${environment.apiUrl}/cart/updateCart`, products, {
            observe: "body",
        });
    }

    public addToCart(productId: number, quantity: number, stock: number, isGuest: boolean): Observable<void> {
        if (isGuest) {
            const cart: { productId: number; productQuantity: number }[] = JSON.parse(
                localStorage.getItem("localCart") || "[]"
            );
            const idx = cart.findIndex((x) => x.productId === productId);
            if (idx === -1) {
                cart.push({ productId, productQuantity: quantity });
            } else {
                cart[idx].productQuantity = Math.min(cart[idx].productQuantity + quantity, stock);
            }
            localStorage.setItem("localCart", JSON.stringify(cart));
            this.cartItemsSubject$.next(this.cartItemsSubject$.value + quantity);
            this.toastService.show("Item added to temporary cart. Log in to save your cart.");
            return of(undefined);
        }

        return this.addProductToCart(productId, quantity, true).pipe(
            tap(() => {
                this.cartItemsSubject$.next(this.cartItemsSubject$.value + quantity);
                this.toastService.show("Item has been added to cart", "success");
            }),
            catchError((err) => {
                this.toastService.show(err.error?.message ?? "Failed to add to cart", "warn");
                return EMPTY;
            }),
            map(() => undefined),
        );
    }

    public updateCartBadge() {
        const localCart = localStorage.getItem("localCart");
        if (localCart) {
            const parsedLocalCart: { productId: number; productQuantity: number }[] = JSON.parse(localCart);
            this.cartItemsSubject$.next(
                parsedLocalCart.reduce((acc, curr) => {
                    return acc + curr.productQuantity;
                }, 0)
            );
        } else {
            this.cartItemsSubject$.next(0);
        }
    }
}
