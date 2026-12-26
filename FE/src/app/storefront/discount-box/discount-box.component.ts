import { Component, EventEmitter, Input, OnDestroy, OnInit, Output, ViewChild } from "@angular/core";
import { FormsModule } from "@angular/forms";
import { ButtonModule } from "primeng/button";
import { InputTextModule } from "primeng/inputtext";
import { MessageModule } from "primeng/message";
import { AutoComplete, AutoCompleteCompleteEvent, AutoCompleteModule, AutoCompleteSelectEvent } from "primeng/autocomplete";
import { TagModule } from "primeng/tag";
import { catchError, debounceTime, of, Subject, switchMap, take, takeUntil } from "rxjs";
import { CartService } from "../services/cart.service";
import { cartDiscount, myDiscount } from "../models/cart.models";
import { discountConditions, discountValueLabel } from "../../shared/utils/discount.utils";

// Discount code box (checkout panel and the guest panel on the cart page).
// Shows the code attached to the cart as the backend evaluated it:
//   applied      -> green, with the saving
//   not applied  -> amber, with what is missing ("Add $12.40 more to use HOLIDAY20")
// One code per order: applying another code keeps whichever saves more (decided by the backend),
// and the message says which one was kept.
// Guest mode: codes need an account, so the code is saved and `loginRequired` is emitted.
// Logged in: the field is an autocomplete. Customers can type any code, or open the list of their
// own codes (My Discounts), each showing what it would do for THIS cart ("Saves $15.44" /
// "Add $46.00 more"); picking one applies it.
@Component({
    selector: "app-discount-box",
    imports: [FormsModule, ButtonModule, InputTextModule, MessageModule, AutoCompleteModule, TagModule],
    templateUrl: "./discount-box.component.html",
    styleUrl: "./discount-box.component.scss",
    standalone: true,
})
export class DiscountBoxComponent implements OnInit, OnDestroy {
    @Input() guest = false;
    @Output() loginRequired = new EventEmitter<void>();
    @ViewChild(AutoComplete) private autocomplete?: AutoComplete;

    private destroy$ = new Subject<void>();

    public discount: cartDiscount | null = null;
    // A typed string, or one of the customer's codes picked from the list
    public codeInput: string | myDiscount = "";
    // The customer's usable codes (not already in the cart), best saving first
    public myCodes: myDiscount[] = [];
    public suggestions: myDiscount[] = [];
    public bestCode: string | null = null;
    public isApplying = false;
    public isRemoving = false;
    // Result of the last apply: success / info (kept the other code) / warn (attached, not applied yet) / error
    public feedback: { severity: "success" | "info" | "warn" | "error"; text: string } | null = null;

    public readonly valueLabel = discountValueLabel;
    public readonly conditions = discountConditions;

    constructor(private cartService: CartService) {}

    ngOnInit(): void {
        this.cartService.discountSubject$.pipe(takeUntil(this.destroy$)).subscribe((d) => {
            this.discount = d;
        });
        if (!this.guest) {
            // Re-read the list whenever the cart's code or totals change: what each code saves
            // depends on the cart (refreshTotals() re-emits the discount after every cart change)
            this.cartService.discountSubject$
                .pipe(
                    debounceTime(150),
                    switchMap(() => this.cartService.getMyDiscounts().pipe(catchError(() => of(null)))),
                    takeUntil(this.destroy$)
                )
                .subscribe((res) => {
                    if (res) this.setMyCodes(res.available);
                });
        }
    }

    private setMyCodes(available: myDiscount[]): void {
        const usable = available.filter((d) => d.status === "available" && !d.inCart);
        // Codes that apply now, highest saving first; then the ones that need a bigger cart
        usable.sort((a, b) => Number(b.applied) - Number(a.applied) || b.savings - a.savings);
        this.myCodes = usable;
        const best = usable[0];
        this.bestCode = best?.applied && best.savings > 0 && best.savings > (this.discount?.applied ? this.discount.savings : 0) ? best.code : null;
        // `suggestions` is only set when the customer opens the list or types (filterCodes): PrimeNG
        // opens the panel whenever suggestions change while the field has focus, which would cover
        // the message of the code just applied.
    }

    get placeholder(): string {
        if (this.guest) return "Discount code";
        if (this.myCodes.length) return `Enter or pick a code (${this.myCodes.length})`;
        return this.discount ? "Have another code?" : "Discount code";
    }

    filterCodes(event: AutoCompleteCompleteEvent): void {
        if (this.isApplying) {
            this.suggestions = []; // a search that fires while the code is being applied must not reopen the list
            return;
        }
        const q = (event.query ?? "").trim().toUpperCase();
        this.suggestions = q
            ? this.myCodes.filter((d) => d.code.includes(q) || (d.description ?? "").toUpperCase().includes(q))
            : [...this.myCodes];
    }

    onPick(event: AutoCompleteSelectEvent): void {
        const picked = event.value as myDiscount;
        this.codeInput = picked.code;
        this.apply();
    }

    get typedCode(): string {
        return (typeof this.codeInput === "string" ? this.codeInput : this.codeInput?.code ?? "").trim();
    }

    ngOnDestroy(): void {
        this.destroy$.next();
        this.destroy$.complete();
    }

    apply(): void {
        const code = this.typedCode.toUpperCase();
        if (!code || this.isApplying) return;
        this.feedback = null;

        if (this.guest) {
            this.cartService.setPendingCode(code);
            this.feedback = { severity: "info", text: `Log in or create an account to use ${code}. We'll apply it right after you log in.` };
            this.loginRequired.emit();
            return;
        }

        this.isApplying = true;
        this.autocomplete?.hide();
        this.cartService
            .applyDiscountCode(code)
            .pipe(take(1))
            .subscribe({
                next: (res) => {
                    this.isApplying = false;
                    this.codeInput = "";
                    this.suggestions = [];
                    this.autocomplete?.hide();
                    // The box shows the attached code and why it does (not) apply; extra text only when
                    // it adds something: the other code was kept, a weaker code was replaced, or no change.
                    if (res.decision === "keep" || res.decision === "already_applied") {
                        this.feedback = { severity: "info", text: res.message };
                    } else if (res.discount?.applied && /more than/.test(res.message)) {
                        this.feedback = { severity: "success", text: res.message };
                    }
                },
                error: (err) => {
                    this.isApplying = false;
                    this.feedback = { severity: "error", text: err?.error?.message ?? "Invalid discount code." };
                },
            });
    }

    remove(): void {
        if (this.isRemoving) return;
        this.isRemoving = true;
        this.feedback = null;
        this.cartService
            .removeDiscountCode()
            .pipe(take(1))
            .subscribe({
                next: () => {
                    this.isRemoving = false;
                    this.cartService.discountSubject$.next(null);
                    this.cartService.refreshTotals();
                },
                error: (err) => {
                    this.isRemoving = false;
                    this.feedback = { severity: "error", text: err?.error?.message ?? "Failed to remove the discount code. Please try again." };
                },
            });
    }
}
