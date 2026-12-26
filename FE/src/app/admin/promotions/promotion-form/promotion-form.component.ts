import { Component, EventEmitter, OnDestroy, Output } from "@angular/core";
import { AbstractControl, FormBuilder, FormGroup, ReactiveFormsModule, ValidationErrors, ValidatorFn, Validators } from "@angular/forms";
import { CurrencyPipe } from "@angular/common";
import { Subscription, catchError, debounceTime, merge, of, switchMap, take, tap } from "rxjs";
import { ButtonModule } from "primeng/button";
import { DrawerModule } from "primeng/drawer";
import { DialogModule } from "primeng/dialog";
import { InputTextModule } from "primeng/inputtext";
import { InputNumberModule } from "primeng/inputnumber";
import { TextareaModule } from "primeng/textarea";
import { SelectModule } from "primeng/select";
import { SelectButtonModule } from "primeng/selectbutton";
import { ToggleSwitchModule } from "primeng/toggleswitch";
import { DatePickerModule } from "primeng/datepicker";
import { TooltipModule } from "primeng/tooltip";
import { AdminPromotion, AUDIENCE_LABEL, MarginImpact, PromotionFieldError, PromotionInput } from "../../models/admin-promotions.models";
import { AdminPromotionsService } from "../../services/admin-promotions.service";
import { ToastService } from "../../../shared/services/toast.service";

export type PromotionFormMode = "create" | "edit";

const CODE_PATTERN = /^[A-Za-z0-9-]+$/;

// Fixed amount: the minimum order must be higher than the amount (same rule as the API)
const minAboveAmount: ValidatorFn = (group: AbstractControl): ValidationErrors | null => {
    if (group.get("discountType")?.value !== "fixed") return null;
    const amount = group.get("amountOff")?.value;
    const min = group.get("minSubtotal")?.value;
    return amount && min && min <= amount ? { minNotAboveAmount: true } : null;
};
const endAfterStart: ValidatorFn = (group: AbstractControl): ValidationErrors | null => {
    const s: Date | null = group.get("startsAt")?.value;
    const e: Date | null = group.get("endsAt")?.value;
    return s && e && e <= s ? { endBeforeStart: true } : null;
};

// Create / edit drawer for promotions (same pattern as the product form: dirty-state guard on close).
// Fields that the API locks after the first use are disabled with an explanation; server-side field
// errors (400/409 `errors[]`) are shown under the matching field.
@Component({
    selector: "app-promotion-form",
    standalone: true,
    imports: [
        ReactiveFormsModule,
        CurrencyPipe,
        ButtonModule,
        DrawerModule,
        DialogModule,
        InputTextModule,
        InputNumberModule,
        TextareaModule,
        SelectModule,
        SelectButtonModule,
        ToggleSwitchModule,
        DatePickerModule,
        TooltipModule,
    ],
    templateUrl: "./promotion-form.component.html",
    styleUrl: "./promotion-form.component.scss",
})
export class PromotionFormComponent implements OnDestroy {
    @Output() saved = new EventEmitter<AdminPromotion>();

    visible = false;
    showDiscardConfirm = false;
    saving: "draft" | "publish" | "save" | null = null;
    mode: PromotionFormMode = "create";
    editing: AdminPromotion | null = null;
    serverErrors: Record<string, string> = {};
    margin: MarginImpact | null = null;
    marginLoading = false;

    readonly kindOptions = [
        { label: "Shared code", value: "shared" },
        { label: "Personal codes", value: "personal" },
    ];
    readonly typeOptions = [
        { label: "Percentage", value: "percent" },
        { label: "Fixed amount", value: "fixed" },
    ];
    readonly audienceOptions = Object.entries(AUDIENCE_LABEL).map(([value, label]) => ({ value, label }));

    form!: FormGroup;
    private subs: Subscription[] = [];
    private skipDirtyCheck = false;

    constructor(
        private fb: FormBuilder,
        private promotionsService: AdminPromotionsService,
        private toastService: ToastService,
    ) {
        this.buildForm();
    }

    get drawerTitle(): string {
        if (this.mode === "create") return "New promotion";
        return this.editing?.isSystem ? "Edit Welcome offer" : "Edit promotion";
    }
    get kind(): string {
        return this.form.get("codeKind")?.value;
    }
    get type(): string {
        return this.form.get("discountType")?.value;
    }
    get audience(): string {
        return this.form.get("audience")?.value;
    }
    get used(): number {
        return this.editing?.usage.used ?? 0;
    }
    // Client-side version of the API warning: a fixed discount above half of the minimum order
    get halfWarning(): boolean {
        const a = this.form.get("amountOff")?.value;
        const m = this.form.get("minSubtotal")?.value;
        return this.type === "fixed" && !!a && !!m && m > a && a * 2 > m;
    }

    open(mode: PromotionFormMode, promotion?: AdminPromotion) {
        this.mode = mode;
        this.editing = mode === "edit" ? (promotion ?? null) : null;
        this.serverErrors = {};
        this.margin = null;
        this.buildForm(this.editing ?? undefined);
        this.visible = true;
    }

    // ── Form ───────────────────────────────────────────────────────

    private buildForm(p?: AdminPromotion) {
        this.subs.forEach((s) => s.unsubscribe());
        this.subs = [];
        this.form = this.fb.group(
            {
                name: [p?.name ?? "", [Validators.required, Validators.maxLength(120)]],
                description: [p?.description ?? "", [Validators.required, Validators.maxLength(255)]],
                codeKind: [p?.codeKind ?? "shared"],
                code: [p?.code ?? "", [Validators.minLength(3), Validators.maxLength(32), Validators.pattern(CODE_PATTERN)]],
                codePrefix: [p?.codePrefix ?? "", [Validators.maxLength(20), Validators.pattern(/^[A-Za-z0-9-]*$/)]],
                validityDays: [p?.validityDays ?? 30, [Validators.min(1), Validators.max(3650)]],
                discountType: [p?.discountType ?? "percent"],
                percentOff: [p?.percentOff ?? null, [Validators.min(1), Validators.max(90)]],
                maxDiscount: [p?.maxDiscount ?? null, [Validators.min(0.01)]],
                amountOff: [p?.amountOff ?? null, [Validators.min(0.01)]],
                minSubtotal: [p?.minSubtotal ?? null, [Validators.min(0.01)]],
                minItems: [p?.minItems ?? null, [Validators.min(1), Validators.max(1000)]],
                firstOrderOnly: [p?.firstOrderOnly ?? false],
                audience: [p?.audience ?? "all"],
                audienceDays: [p?.audienceDays ?? null, [Validators.min(1), Validators.max(3650)]],
                audienceMinSpent: [p?.audienceMinSpent ?? null, [Validators.min(0.01)]],
                totalLimit: [p?.totalLimit ?? null, [Validators.min(1)]],
                perCustomerLimit: [p?.perCustomerLimit ?? 1, [Validators.required, Validators.min(1), Validators.max(1000)]],
                startsAt: [p?.startsAt ? new Date(p.startsAt) : null],
                endsAt: [p?.endsAt ? new Date(p.endsAt) : null],
                showInMyDiscounts: [p?.showInMyDiscounts ?? false],
            },
            { validators: [minAboveAmount, endAfterStart] },
        );

        // Locked fields (the API rejects changes to them)
        if (p?.locked.codeKind) this.form.get("codeKind")?.disable();
        if (p?.locked.discountType) this.form.get("discountType")?.disable();
        if (p?.locked.code) this.form.get("code")?.disable();
        if (p && p.usage.used > 0) this.form.get("totalLimit")?.addValidators(Validators.min(p.usage.used));

        this.applyConditionalValidators();
        this.subs.push(
            merge(this.form.get("codeKind")!.valueChanges, this.form.get("discountType")!.valueChanges, this.form.get("audience")!.valueChanges).subscribe(() =>
                this.applyConditionalValidators(),
            ),
        );
        // A server error disappears as soon as the field is edited
        this.subs.push(
            this.form.valueChanges.subscribe(() => {
                for (const key of Object.keys(this.serverErrors)) if (this.form.get(key)?.dirty) delete this.serverErrors[key];
            }),
        );
        // Live margin warning for the money terms being edited
        const terms = ["discountType", "percentOff", "maxDiscount", "amountOff", "minSubtotal"].map((k) => this.form.get(k)!.valueChanges);
        this.subs.push(
            merge(of(null), ...terms)
                .pipe(
                    // Hide the previous result at once: it describes terms that are no longer in the form
                    tap(() => (this.margin = null)),
                    debounceTime(400),
                    switchMap(() => {
                        const v = this.form.getRawValue();
                        // Only for complete, valid terms (a fixed amount needs a minimum order above it)
                        const ready =
                            v.discountType === "percent" ? !!v.percentOff : !!v.amountOff && !!v.minSubtotal && v.minSubtotal > v.amountOff;
                        if (!ready) return of(null);
                        this.marginLoading = true;
                        return this.promotionsService
                            .marginImpact({
                                discountType: v.discountType,
                                percentOff: v.discountType === "percent" ? v.percentOff : null,
                                maxDiscount: v.discountType === "percent" ? v.maxDiscount : null,
                                amountOff: v.discountType === "fixed" ? v.amountOff : null,
                                minSubtotal: v.minSubtotal,
                            })
                            .pipe(catchError(() => of(null)));
                    }),
                )
                .subscribe((m) => {
                    this.margin = m;
                    this.marginLoading = false;
                }),
        );
    }

    // Validation depends on the kind / type / customer group (same rules as the API). Fields that are
    // not shown for the current choice are not validated at all: they are not sent, and an error on
    // a hidden field would block saving without anything visible (e.g. a 2-letter code typed before
    // switching to personal codes).
    private applyConditionalValidators() {
        const set = (name: string, mode: "hidden" | "optional" | "required", base: ValidatorFn[]) => {
            const c = this.form.get(name)!;
            c.setValidators(mode === "hidden" ? null : mode === "required" ? [Validators.required, ...base] : base);
            c.updateValueAndValidity({ emitEvent: false });
        };
        const shared = this.kind === "shared";
        const fixed = this.type === "fixed";
        const days = this.audience === "new" || this.audience === "inactive";
        set("code", shared ? "required" : "hidden", [Validators.minLength(3), Validators.maxLength(32), Validators.pattern(CODE_PATTERN)]);
        set("codePrefix", shared ? "hidden" : "optional", [Validators.maxLength(20), Validators.pattern(/^[A-Za-z0-9-]*$/)]);
        set("validityDays", shared ? "hidden" : "required", [Validators.min(1), Validators.max(3650)]);
        set("percentOff", fixed ? "hidden" : "required", [Validators.min(1), Validators.max(90)]);
        set("maxDiscount", fixed ? "hidden" : "optional", [Validators.min(0.01)]);
        set("amountOff", fixed ? "required" : "hidden", [Validators.min(0.01)]);
        set("minSubtotal", fixed ? "required" : "optional", [Validators.min(0.01)]);
        set("audienceDays", days ? "required" : "hidden", [Validators.min(1), Validators.max(3650)]);
        set("audienceMinSpent", this.audience === "top_spenders" ? "required" : "hidden", [Validators.min(0.01)]);
        this.form.updateValueAndValidity({ emitEvent: false });
    }

    // Names shown in the "Please check: …" message
    private static readonly LABELS: Record<string, string> = {
        name: "Internal name",
        description: "Customer-facing description",
        code: "Code",
        codePrefix: "Code prefix",
        validityDays: "Each code valid for",
        percentOff: "Percentage off",
        maxDiscount: "Maximum discount",
        amountOff: "Amount off",
        minSubtotal: "Minimum order",
        minItems: "Minimum items",
        audienceDays: "Customer group days",
        audienceMinSpent: "Spent at least",
        totalLimit: "Total uses",
        perCustomerLimit: "Uses per customer",
        startsAt: "Starts",
        endsAt: "Ends",
    };

    private invalidFieldNames(): string[] {
        const names = Object.entries(this.form.controls)
            .filter(([, c]) => c.invalid)
            .map(([k]) => k);
        if (this.form.errors?.["minNotAboveAmount"]) names.push("minSubtotal");
        if (this.form.errors?.["endBeforeStart"]) names.push("endsAt");
        return [...new Set(names)];
    }

    // The button is at the bottom of a long form, so an error next to e.g. "Internal name" can be out of
    // view: bring the first error into view and put the cursor in that field.
    // The message is rendered by the next change detection (for server errors: after the response
    // handler), so wait a few frames for it to appear.
    private revealFirstError(attempt = 0) {
        requestAnimationFrame(() => {
            const first = document.querySelector<HTMLElement>("[data-test=promotion-form] .field-error");
            if (!first) {
                if (attempt < 10) this.revealFirstError(attempt + 1);
                return;
            }
            first.scrollIntoView({ behavior: "smooth", block: "center" });
            first.closest(".form-field")?.querySelector<HTMLElement>("input, textarea")?.focus({ preventScroll: true });
        });
    }

    // e.g. "Christmas sale" -> CHRISTMA-4F2K
    generateCode() {
        const base = (this.form.get("name")?.value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8) || "PROMO";
        const rand = Array.from({ length: 4 }, () => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[Math.floor(Math.random() * 32)]).join("");
        const c = this.form.get("code")!;
        c.setValue(`${base}-${rand}`);
        c.markAsDirty();
    }

    fieldError(name: string): string | null {
        if (this.serverErrors[name]) return this.serverErrors[name];
        const c = this.form.get(name);
        if (!c || !c.touched || c.valid) return null;
        if (c.errors?.["required"]) return "Required";
        if (c.errors?.["pattern"]) return "Only letters, digits and -";
        if (c.errors?.["minlength"]) return `At least ${c.errors["minlength"].requiredLength} characters`;
        if (c.errors?.["maxlength"]) return `At most ${c.errors["maxlength"].requiredLength} characters`;
        if (c.errors?.["min"]) return `Must be at least ${c.errors["min"].min}`;
        if (c.errors?.["max"]) return `Must be at most ${c.errors["max"].max}`;
        return "Invalid value";
    }

    // ── Save ───────────────────────────────────────────────────────

    private payload(): PromotionInput {
        const v = this.form.getRawValue();
        const fixed = v.discountType === "fixed";
        const body: PromotionInput = {
            name: v.name.trim(),
            description: v.description.trim(),
            codeKind: v.codeKind,
            discountType: v.discountType,
            percentOff: fixed ? null : v.percentOff,
            maxDiscount: fixed ? null : v.maxDiscount,
            amountOff: fixed ? v.amountOff : null,
            minSubtotal: v.minSubtotal,
            minItems: v.minItems,
            firstOrderOnly: v.firstOrderOnly,
            audience: v.audience,
            audienceDays: v.audience === "new" || v.audience === "inactive" ? v.audienceDays : null,
            audienceMinSpent: v.audience === "top_spenders" ? v.audienceMinSpent : null,
            totalLimit: v.totalLimit,
            perCustomerLimit: v.perCustomerLimit,
            startsAt: v.startsAt ? new Date(v.startsAt).toISOString() : null,
            endsAt: v.endsAt ? new Date(v.endsAt).toISOString() : null,
        };
        if (v.codeKind === "shared") {
            body.code = (v.code ?? "").trim().toUpperCase();
            body.showInMyDiscounts = v.showInMyDiscounts;
        } else {
            body.codePrefix = (v.codePrefix ?? "").trim().toUpperCase() || null;
            body.validityDays = v.validityDays;
        }
        // Locked fields are not sent (unchanged)
        if (this.editing?.locked.code) delete body.code;
        if (this.editing?.locked.codeKind) delete (body as Partial<PromotionInput>).codeKind;
        if (this.editing?.locked.discountType) delete (body as Partial<PromotionInput>).discountType;
        return body;
    }

    submit(how: "draft" | "publish" | "save") {
        if (this.form.invalid) {
            this.form.markAllAsTouched();
            const labels = this.invalidFieldNames().map((k) => PromotionFormComponent.LABELS[k] ?? k);
            this.toastService.show(`Please check: ${labels.join(", ")}.`, "warn");
            this.revealFirstError();
            return;
        }
        this.saving = how;
        this.serverErrors = {};
        const body = this.payload();
        const call =
            this.mode === "edit" && this.editing
                ? this.promotionsService.update(this.editing.id, body)
                : this.promotionsService.create({ ...body, publish: how === "publish" });

        call.pipe(take(1)).subscribe({
            next: (res) => {
                this.saving = null;
                const verb = this.mode === "edit" ? "updated" : how === "publish" ? "created and published" : "saved as draft";
                if (res.warnings.length) this.toastService.show(`Promotion ${verb}. ${res.warnings.join(" ")}`, "warn", 9000);
                else this.toastService.show(`Promotion ${verb}`, "success");
                this.form.markAsPristine();
                this.doClose();
                this.saved.emit(res.promotion);
            },
            error: (err) => {
                this.saving = null;
                const errors: PromotionFieldError[] = err?.error?.errors ?? [];
                for (const e of errors) this.serverErrors[e.path] = e.message.charAt(0).toUpperCase() + e.message.slice(1);
                for (const e of errors) this.form.get(e.path)?.markAsPristine();
                this.toastService.show(err?.error?.message ?? "Failed to save the promotion", "error");
                if (errors.length) this.revealFirstError();
            },
        });
    }

    // ── Close with dirty-state guard ───────────────────────────────

    onDrawerHide() {
        if (this.skipDirtyCheck) return;
        if (this.form?.dirty) {
            setTimeout(() => {
                this.visible = true;
                this.showDiscardConfirm = true;
            }, 0);
        }
    }

    requestClose() {
        if (this.form?.dirty) this.showDiscardConfirm = true;
        else this.doClose();
    }

    confirmDiscard() {
        this.showDiscardConfirm = false;
        this.doClose();
    }

    private doClose() {
        this.skipDirtyCheck = true;
        this.visible = false;
        setTimeout(() => (this.skipDirtyCheck = false), 100);
    }

    ngOnDestroy() {
        this.subs.forEach((s) => s.unsubscribe());
    }
}
