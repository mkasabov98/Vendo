import { Component, ElementRef, EventEmitter, OnDestroy, Output, ViewChild } from "@angular/core";
import { AbstractControl, FormBuilder, FormGroup, FormsModule, ReactiveFormsModule, ValidationErrors, Validators } from "@angular/forms";
import { Subscription, catchError, debounceTime, forkJoin, of, startWith, switchMap, take } from "rxjs";
import { ButtonModule } from "primeng/button";
import { DrawerModule } from "primeng/drawer";
import { DialogModule } from "primeng/dialog";
import { InputTextModule } from "primeng/inputtext";
import { SelectModule } from "primeng/select";
import { SelectButtonModule } from "primeng/selectbutton";
import { ToggleSwitchModule } from "primeng/toggleswitch";
import { DatePickerModule } from "primeng/datepicker";
import { TooltipModule } from "primeng/tooltip";
import { AdminBanner, BannerInput, PLACEHOLDER_HELP } from "../../models/admin-banners.models";
import { AdminBannersService } from "../../services/admin-banners.service";
import { AdminPromotionsService } from "../../services/admin-promotions.service";
import { AdminCategoriesService } from "../../services/admin-categories.service";
import { ToastService } from "../../../shared/services/toast.service";
import { BANNER_BACKGROUNDS } from "../../../shared/constants/banner-backgrounds";
import { PublicBanner } from "../../../storefront/models/banner.models";
import { PromoBannerComponent } from "../../../storefront/promo-banner/promo-banner.component";

const endAfterStart = (g: AbstractControl): ValidationErrors | null => {
    const s: Date | null = g.get("startsAt")?.value;
    const e: Date | null = g.get("endsAt")?.value;
    return s && e && e <= s ? { endBeforeStart: true } : null;
};

// Create / edit drawer for campaign banners with a live preview: the storefront banner component
// itself, fed by the backend preview (same placeholder filling as the storefront), as hero or slim
// bar, desktop or phone width.
@Component({
    selector: "app-banner-form",
    standalone: true,
    imports: [
        ReactiveFormsModule,
        FormsModule,
        ButtonModule,
        DrawerModule,
        DialogModule,
        InputTextModule,
        SelectModule,
        SelectButtonModule,
        ToggleSwitchModule,
        DatePickerModule,
        TooltipModule,
        PromoBannerComponent,
    ],
    templateUrl: "./banner-form.component.html",
    styleUrl: "./banner-form.component.scss",
})
export class BannerFormComponent implements OnDestroy {
    @Output() saved = new EventEmitter<AdminBanner>();
    @ViewChild("headlineInput") headlineInput?: ElementRef<HTMLInputElement>;
    @ViewChild("subtextInput") subtextInput?: ElementRef<HTMLInputElement>;

    visible = false;
    showDiscardConfirm = false;
    saving = false;
    editing: AdminBanner | null = null;
    form!: FormGroup;
    serverErrors: Record<string, string> = {};
    previewErrors: { path: string; message: string }[] = [];
    preview: PublicBanner | null = null;
    previewVariant: "hero" | "slim" = "hero";
    previewDevice: "desktop" | "mobile" = "desktop";
    promotionOptions: { label: string; value: number | null }[] = [];
    categoryOptions: { label: string; value: number | null }[] = [];
    private lastTextField: "headline" | "subtext" = "headline";

    readonly backgrounds = BANNER_BACKGROUNDS;
    readonly placeholders = PLACEHOLDER_HELP;
    readonly variantOptions = [
        { label: "Home page (hero)", value: "hero" },
        { label: "Other pages (slim bar)", value: "slim" },
    ];
    readonly deviceOptions = [
        { label: "Desktop", value: "desktop", icon: "pi pi-desktop" },
        { label: "Phone", value: "mobile", icon: "pi pi-mobile" },
    ];

    private subs: Subscription[] = [];
    private skipDirtyCheck = false;

    constructor(
        private fb: FormBuilder,
        private bannersService: AdminBannersService,
        private promotionsService: AdminPromotionsService,
        private categoriesService: AdminCategoriesService,
        private toastService: ToastService,
    ) {
        this.buildForm();
    }

    get title(): string {
        return this.editing ? "Edit banner" : "New banner";
    }

    open(banner?: AdminBanner) {
        this.editing = banner ?? null;
        this.serverErrors = {};
        this.previewVariant = "hero";
        this.previewDevice = "desktop";
        this.buildForm(banner);
        this.visible = true;
        forkJoin({
            promotions: this.promotionsService.list({ kind: "shared", status: "all", itemsPerPage: 100, sortBy: "name", sortDir: "asc" }).pipe(catchError(() => of(null))),
            categories: this.categoriesService.getCategories().pipe(catchError(() => of([]))),
        })
            .pipe(take(1))
            .subscribe(({ promotions, categories }) => {
                const statusLabel: Record<string, string> = { active: "", scheduled: " (scheduled)", paused: " (paused)", draft: " (draft)", expired: " (ended)", exhausted: " (used up)" };
                this.promotionOptions = [
                    { label: "No promotion", value: null },
                    ...(promotions?.data ?? []).map((p) => ({ label: `${p.name} — ${p.code}${statusLabel[p.status] ?? ""}`, value: p.id })),
                ];
                this.categoryOptions = [{ label: "No button", value: null }, ...categories.filter((c) => c.isActive).map((c) => ({ label: c.categoryName, value: c.id }))];
            });
    }

    private buildForm(b?: AdminBanner) {
        this.subs.forEach((s) => s.unsubscribe());
        this.subs = [];
        this.form = this.fb.group(
            {
                name: [b?.name ?? "", [Validators.required, Validators.maxLength(120)]],
                headline: [b?.headline ?? "", [Validators.required, Validators.maxLength(120)]],
                subtext: [b?.subtext ?? "", [Validators.maxLength(200)]],
                backgroundKey: [b?.backgroundKey ?? "brand"],
                promotionId: [b?.promotionId ?? null],
                ctaLabel: [b?.ctaLabel ?? "", [Validators.maxLength(40)]],
                ctaCategoryId: [b?.ctaCategoryId ?? null],
                showCountdown: [b?.showCountdown ?? false],
                startsAt: [b?.startsAt ? new Date(b.startsAt) : null],
                endsAt: [b?.endsAt ? new Date(b.endsAt) : null],
                isEnabled: [b?.isEnabled ?? true],
            },
            { validators: endAfterStart },
        );
        // Live preview (debounced), rendered by the backend exactly like the storefront
        this.subs.push(
            this.form.valueChanges
                .pipe(
                    startWith(null),
                    debounceTime(300),
                    switchMap(() => this.bannersService.preview(this.payload(true)).pipe(catchError(() => of(null)))),
                )
                .subscribe((p) => {
                    if (!p) return;
                    this.preview = p.banner;
                    this.previewErrors = p.errors;
                }),
        );
        this.subs.push(
            this.form.valueChanges.subscribe(() => {
                for (const key of Object.keys(this.serverErrors)) if (this.form.get(key)?.dirty) delete this.serverErrors[key];
            }),
        );
    }

    private payload(forPreview = false): BannerInput {
        const v = this.form.getRawValue();
        const text = (s: string | null) => (s && s.trim() ? s.trim() : null);
        const body: BannerInput = {
            name: forPreview ? v.name || "preview" : v.name.trim(),
            headline: forPreview ? v.headline ?? "" : v.headline.trim(),
            subtext: text(v.subtext),
            backgroundKey: v.backgroundKey,
            promotionId: v.promotionId,
            ctaLabel: v.ctaCategoryId ? text(v.ctaLabel) : null,
            ctaCategoryId: v.ctaCategoryId,
            showCountdown: v.showCountdown,
            startsAt: v.startsAt ? new Date(v.startsAt).toISOString() : null,
            endsAt: v.endsAt ? new Date(v.endsAt).toISOString() : null,
            isEnabled: v.isEnabled,
        };
        return body;
    }

    // Placeholder chips: insert at the cursor of the last text field used (headline by default).
    // The chips never take focus (mousedown is prevented), so the cursor stays in the text field and
    // the insert happens at once — typing right after a click goes into the field, not to the chip
    // (a focused chip would be "clicked" again by every space typed).
    rememberField(field: "headline" | "subtext") {
        this.lastTextField = field;
    }

    insert(placeholder: string) {
        const field = this.lastTextField;
        const el = (field === "headline" ? this.headlineInput : this.subtextInput)?.nativeElement;
        const c = this.form.get(field)!;
        const value: string = c.value ?? "";
        const focused = el !== undefined && document.activeElement === el;
        const at = focused ? (el.selectionStart ?? value.length) : value.length;
        const end = focused ? (el.selectionEnd ?? at) : at;
        c.setValue(value.slice(0, at) + placeholder + value.slice(end)); // writes the input's value synchronously
        c.markAsDirty();
        if (el) {
            el.focus();
            el.setSelectionRange(at + placeholder.length, at + placeholder.length);
        }
    }

    // Errors from the backend check (placeholders the promotion cannot fill, countdown without an end…)
    previewErrorFor(path: string): string | null {
        const e = this.previewErrors.find((x) => x.path === path);
        return e ? e.message.charAt(0).toUpperCase() + e.message.slice(1) : null;
    }

    fieldError(name: string): string | null {
        if (this.serverErrors[name]) return this.serverErrors[name];
        const c = this.form.get(name);
        if (c && c.touched && c.invalid) {
            if (c.errors?.["required"]) return "Required";
            if (c.errors?.["maxlength"]) return `At most ${c.errors["maxlength"].requiredLength} characters`;
        }
        return null;
    }

    submit() {
        if (this.form.invalid) {
            this.form.markAllAsTouched();
            this.toastService.show("Please fill in the highlighted fields.", "warn");
            this.revealFirstError();
            return;
        }
        this.saving = true;
        this.serverErrors = {};
        const body = this.payload();
        const call = this.editing ? this.bannersService.update(this.editing.id, body) : this.bannersService.create(body);
        call.pipe(take(1)).subscribe({
            next: (b) => {
                this.saving = false;
                const note = b.status === "live" ? "It is live on the storefront." : b.status === "hidden" ? "Another banner that started later is live; this one is hidden until then." : "";
                this.toastService.show(`Banner ${this.editing ? "updated" : "created"}. ${note}`.trim(), b.status === "hidden" ? "warn" : "success");
                this.form.markAsPristine();
                this.doClose();
                this.saved.emit(b);
            },
            error: (err) => {
                this.saving = false;
                const errors: { path: string; message: string }[] = err?.error?.errors ?? [];
                for (const e of errors) {
                    this.serverErrors[e.path] = e.message.charAt(0).toUpperCase() + e.message.slice(1);
                    this.form.get(e.path)?.markAsPristine();
                }
                this.toastService.show(err?.error?.message ?? "Failed to save the banner", "error");
                this.revealFirstError();
            },
        });
    }

    private revealFirstError(attempt = 0) {
        requestAnimationFrame(() => {
            const first = document.querySelector<HTMLElement>("[data-test=banner-form] .field-error");
            if (!first) {
                if (attempt < 10) this.revealFirstError(attempt + 1);
                return;
            }
            first.scrollIntoView({ behavior: "smooth", block: "center" });
            first.closest(".form-field")?.querySelector<HTMLElement>("input")?.focus({ preventScroll: true });
        });
    }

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
