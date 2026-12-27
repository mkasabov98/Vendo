import { Component, EventEmitter, OnDestroy, OnInit, Output } from "@angular/core";
import { CreateAddressComponent } from "../create-address/create-address.component";
import { ButtonModule } from "primeng/button";
import { SelectModule } from "primeng/select";
import { FloatLabel } from "primeng/floatlabel";
import { MessageModule } from "primeng/message";
import { InputTextModule } from "primeng/inputtext";
import { TooltipModule } from "primeng/tooltip";
import { address } from "../models/address.models";
import { AddressService } from "../services/address.service";
import { firstValueFrom, Subject, take, takeUntil } from "rxjs";
import { FormsModule } from "@angular/forms";
import { CartService } from "../services/cart.service";
import { cartDiscount, cartTotals, checkoutConflict } from "../models/cart.models";
import { Stripe, StripeCardElement } from "@stripe/stripe-js";
import { DiscountBoxComponent } from "../discount-box/discount-box.component";
import { discountSummaryLabel } from "../../shared/utils/discount.utils";
import { HttpErrorResponse } from "@angular/common/http";
import { LoadErrorComponent } from "../../shared/components/load-error/load-error.component";
import { failureText } from "../../shared/errors/failure";
import { report } from "../../shared/monitoring/monitoring";

@Component({
    selector: "app-process-order",
    imports: [
        FormsModule,
        CreateAddressComponent,
        MessageModule,
        ButtonModule,
        SelectModule,
        FloatLabel,
        InputTextModule,
        TooltipModule,
        DiscountBoxComponent,
        LoadErrorComponent,
    ],
    templateUrl: "./process-order.component.html",
    styleUrl: "./process-order.component.scss",
    standalone: true,
})
export class ProcessOrderComponent implements OnInit, OnDestroy {
    @Output() paymentComplete = new EventEmitter<void>();

    private stripe: Stripe | null = null;
    private cardElement: StripeCardElement | null = null;
    private destroy$ = new Subject<void>();

    public currentStep = 1;
    public hasUnavailableItems = false;
    public addresses: address[] = [];
    public selectedAddress: address | null = null;
    public isProcessing = false;
    public cardComplete = false;
    public cardError: string | null = null;
    public addressesError: string | null = null;

    // Subtotal / discount / total from the backend: the same calculation used for the Stripe charge.
    public totals: cartTotals | null = null;
    public discount: cartDiscount | null = null;
    public readonly summaryLabel = discountSummaryLabel;

    constructor(private addressService: AddressService, private cartService: CartService) {}

    ngOnInit(): void {
        this.cartService.getStripe().then((stripe) => {
            this.stripe = stripe;
        });
        this.cartService.unavailableItems$.pipe(takeUntil(this.destroy$)).subscribe((val) => {
            this.hasUnavailableItems = val;
        });
        this.fetchAddresses();
        // Follow the shared totals: they change when quantities are edited in the cart table next to
        // this panel (previously the subtotal here was read once and went stale).
        this.cartService.totals$.pipe(takeUntil(this.destroy$)).subscribe((totals) => {
            this.totals = totals;
        });
        this.cartService.discountSubject$.pipe(takeUntil(this.destroy$)).subscribe((d) => {
            this.discount = d;
        });
        this.cartService.refreshTotals(); // totals + the attached code, as the backend evaluates them
    }

    ngOnDestroy(): void {
        this.cardElement?.destroy();
        this.destroy$.next();
        this.destroy$.complete();
    }

    fetchAddresses() {
        this.addressesError = null;
        this.addressService
            .getAddresses()
            .pipe(take(1))
            .subscribe({
                next: (res) => {
                    this.addresses = res;
                    this.selectedAddress = res.find((a) => a.isDefault) ?? null;
                },
                error: (err) => (this.addressesError = failureText(err)),
            });
    }

    onAddressCreate() {
        this.fetchAddresses();
    }

    onProceedToPayment() {
        this.currentStep = 2;
        setTimeout(() => this.mountCardElement(), 0);
    }

    goBack() {
        this.currentStep = 1;
        this.cardComplete = false;
        this.cardError = null;
        this.cardElement?.destroy();
        this.cardElement = null;
    }

    private mountCardElement() {
        if (!this.stripe || this.cardElement) return;
        const elements = this.stripe.elements();
        this.cardElement = elements.create("card", {
            style: {
                base: {
                    fontSize: "16px",
                    fontFamily: "inherit",
                    color: "#495057",
                    "::placeholder": { color: "#6c757d" },
                },
                invalid: { color: "#dc3545" },
            },
            hidePostalCode: true
        });
        this.cardElement.mount("#card-element");
        this.cardElement.on("change", (event) => {
            this.cardComplete = event.complete;
            this.cardError = event.error?.message ?? null;
        });
    }

    async handlePayment() {
        if (!this.stripe || !this.cardElement || !this.selectedAddress?.id || this.isProcessing || !this.totals) return;

        this.isProcessing = true;
        this.cardError = null;

        let orderId: number | undefined;
        try {
            // The total shown above "Pay Now": the backend refuses (409) instead of charging a different amount
            const expectedTotalCents = Math.round(this.totals.total * 100);
            const intent = await firstValueFrom(this.cartService.initiatePayment(this.selectedAddress.id, expectedTotalCents));
            orderId = intent.orderId;
            const { clientSecret } = intent;

            const { error, paymentIntent } = await this.stripe.confirmCardPayment(clientSecret, {
                payment_method: { card: this.cardElement },
            });

            if (error) {
                this.cardError = error.message ?? "Payment failed";
                // A declined or mistyped card is normal. The other types mean our setup or Stripe is broken.
                if (error.type !== "card_error" && error.type !== "validation_error") {
                    // type and code only: the message can quote what the customer typed
                    report(new Error(`Stripe ${error.type} ${error.code ?? ""}`.trim()), { event: "checkout.confirm_failed", orderId: String(orderId) });
                }
            } else if (paymentIntent?.status === "succeeded") {
                this.paymentComplete.emit();
            }
        } catch (err: any) {
            // API errors are reported by apiFailureInterceptor. Anything else used to be swallowed here.
            if (!(err instanceof HttpErrorResponse)) report(err, { event: "checkout.failed", ...(orderId && { orderId: String(orderId) }) });
            const body = err?.error as (checkoutConflict & { errors?: string[] }) | undefined;
            if (err?.status === 409 && (body?.code === "TOTAL_CHANGED" || body?.code === "DISCOUNT_UNAVAILABLE")) {
                // Nothing was charged. Show the new total so the customer can decide, then they press Pay again.
                this.cartService.refreshTotals();
                const reason = body.discount?.message ?? (body.code === "DISCOUNT_UNAVAILABLE" ? body.message : null);
                this.cardError =
                    `Your total has changed${reason ? `: ${reason}` : "."} ` +
                    `Nothing was charged. Please check the new total and press Pay Now again.`;
            } else {
                this.cardError = body?.errors?.length ? body.errors.join(" ") : (body?.message ?? "An unexpected error occurred");
            }
        } finally {
            this.isProcessing = false;
        }
    }
}
