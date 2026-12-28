import { Component, EventEmitter, OnDestroy, Output } from "@angular/core";
import { FormBuilder, FormGroup, FormsModule, ReactiveFormsModule, Validators } from "@angular/forms";
import { CurrencyPipe } from "@angular/common";
import { Subscription, take } from "rxjs";
import { ButtonModule } from "primeng/button";
import { DrawerModule } from "primeng/drawer";
import { SelectModule } from "primeng/select";
import { InputTextModule } from "primeng/inputtext";
import { InputNumberModule } from "primeng/inputnumber";
import { TextareaModule } from "primeng/textarea";
import { ToggleSwitchModule } from "primeng/toggleswitch";
import { DialogModule } from "primeng/dialog";
import { AdminProduct, AdminProductDocument, ProductSavePayload, StockChangedConflict } from "../../models/admin-products.models";
import { AdminProductsService } from "../../services/admin-products.service";
import { AdminCategoriesService } from "../../services/admin-categories.service";
import { ToastService } from "../../../shared/services/toast.service";
import { CatalogEditor, finalPrice, MAX_PRICE } from "./variant-editor/catalog-editor";
import { VariantEditorComponent } from "./variant-editor/variant-editor.component";

export type ProductFormMode = "create" | "edit" | "copy";

// The product without options has one (hidden) default variant: its SKU and the stock the form loaded
interface DefaultVariant {
    id?: number;
    stockBefore?: number;
}

@Component({
    selector: "app-product-form",
    standalone: true,
    imports: [
        ReactiveFormsModule,
        FormsModule,
        CurrencyPipe,
        ButtonModule,
        DrawerModule,
        SelectModule,
        InputTextModule,
        InputNumberModule,
        TextareaModule,
        ToggleSwitchModule,
        DialogModule,
        VariantEditorComponent,
    ],
    templateUrl: "./product-form.component.html",
    styleUrl: "./product-form.component.scss",
})
export class ProductFormComponent implements OnDestroy {
    @Output() saved = new EventEmitter<AdminProduct>();

    visible = false;
    loading = false;
    showDiscardConfirm = false;
    showStockZeroWarning = false;
    stockZeroCartCount = 0;
    stockZeroVariantCount = 0;
    stockZeroLoading = false;
    saving = false;
    mode: ProductFormMode = "create";
    categoryOptions: { label: string; value: number }[] = [];
    private categoryActiveMap = new Map<number, boolean>();

    form!: FormGroup;
    // Options and variants (CatalogEditor); `hasOptions` off = a product without options (stock + SKU fields)
    editor = new CatalogEditor();
    hasOptions = false;
    catalogDirty = false;
    private loadedHadOptions = false;
    private defaultVariant: DefaultVariant = {};
    private originalStock: number | null = null;
    private autoDeactivated = false; // the "no stock / inactive category" lock switched isActive off

    stockConflict: StockChangedConflict | null = null;
    private editingId: number | null = null;
    private pendingSavePayload: ProductSavePayload | null = null;
    private skipDirtyCheck = false;
    private subs: Subscription[] = [];

    get drawerTitle(): string {
        return { create: "New Product", edit: "Edit Product", copy: "Copy Product" }[this.mode];
    }

    get defaults(): { supplyPrice: number | null; margin: number | null } {
        return { supplyPrice: this.form?.get("supplyPrice")?.value ?? null, margin: this.form?.get("margin")?.value ?? null };
    }

    get finalPricePreview(): number {
        const { supplyPrice, margin } = this.defaults;
        return finalPrice(supplyPrice ?? 0, margin ?? 0);
    }

    get priceTooHigh(): boolean {
        return this.finalPricePreview > MAX_PRICE;
    }

    get dirty(): boolean {
        return !!this.form?.dirty || this.catalogDirty;
    }

    // Stock the storefront will sell: the variants' total, or the product's stock field
    get totalStock(): number {
        return this.hasOptions ? this.editor.totalStock : (this.form?.get("stock")?.value ?? 0);
    }

    get catalogProblems(): string[] {
        return this.hasOptions ? this.editor.problems(this.defaults) : [];
    }

    get canSave(): boolean {
        return !!this.form && this.form.valid && !this.priceTooHigh && this.catalogProblems.length === 0 && !this.loading;
    }

    // Adding/removing a whole option on a saved product replaces all its variants (ordered ones are archived)
    get structureChanged(): boolean {
        return this.mode === "edit" && this.loadedHadOptions && this.editor.includedRows.every((r) => r.id === undefined);
    }

    constructor(
        private fb: FormBuilder,
        private adminProductsService: AdminProductsService,
        private adminCategoriesService: AdminCategoriesService,
        private toastService: ToastService,
    ) {
        this.buildForm();
    }

    open(mode: ProductFormMode, product?: AdminProduct) {
        this.mode = mode;
        this.editingId = mode === "edit" ? (product?.id ?? null) : null;
        this.stockConflict = null;
        this.visible = true;
        this.loadCategories();

        if (!product) {
            this.applyDocument(undefined);
            return;
        }
        // The list has no options/variants: load the full product
        this.loading = true;
        this.buildForm(product);
        this.form.disable({ emitEvent: false });
        this.adminProductsService
            .getProduct(product.id)
            .pipe(take(1))
            .subscribe({
                next: (doc) => {
                    this.loading = false;
                    this.applyDocument(doc);
                },
                error: () => {
                    this.loading = false;
                    this.visible = false;
                    this.toastService.show("Failed to load the product", "error");
                },
            });
    }

    private applyDocument(doc: AdminProductDocument | undefined) {
        const copy = this.mode === "copy";
        this.hasOptions = !!doc && doc.options.length > 0;
        this.loadedHadOptions = this.hasOptions && !copy;
        this.editor = this.hasOptions ? CatalogEditor.fromProduct(doc!, copy) : new CatalogEditor();
        const single = doc && !this.hasOptions ? (doc.variants.find((v) => v.isDefault) ?? doc.variants[0]) : undefined;
        this.defaultVariant = single && !copy ? { id: single.id, stockBefore: single.stock } : {};
        this.originalStock = doc && !copy ? doc.stock : null;
        this.catalogDirty = false;
        this.buildForm(doc, single?.sku ?? "");
        this.syncIsActiveState();
    }

    private loadCategories() {
        this.adminCategoriesService
            .getCategories()
            .pipe(take(1))
            .subscribe({
                next: (cats) => {
                    this.categoryActiveMap = new Map(cats.map((c) => [c.id, c.isActive]));
                    this.categoryOptions = cats.map((c) => ({
                        label: c.isActive ? c.categoryName : `${c.categoryName} (Inactive)`,
                        value: c.id,
                    }));
                    this.syncIsActiveState();
                },
                error: () => this.toastService.show("Failed to load categories", "error"),
            });
    }

    // ── Options on / off ───────────────────────────────────────────────────────────────────────

    setHasOptions(on: boolean) {
        this.hasOptions = on;
        if (on && this.editor.options.length === 0) {
            this.editor.addOption("Size");
        }
        this.onCatalogChanged();
    }

    onCatalogChanged() {
        this.catalogDirty = true;
        this.syncIsActiveState();
    }

    // ── Closing ────────────────────────────────────────────────────────────────────────────────

    onDrawerHide() {
        if (this.skipDirtyCheck) return;
        if (this.dirty) {
            setTimeout(() => {
                this.visible = true;
                this.showDiscardConfirm = true;
            }, 0);
        }
    }

    requestClose() {
        if (this.dirty) this.showDiscardConfirm = true;
        else this.doClose();
    }

    confirmDiscard() {
        this.showDiscardConfirm = false;
        this.doClose();
    }

    cancelDiscard() {
        this.showDiscardConfirm = false;
    }

    get selectedCategoryIsInactive(): boolean {
        const catId = this.form?.get("productCategoryId")?.value;
        if (!catId) return false;
        return this.categoryActiveMap.get(catId) === false;
    }

    // ── Saving ─────────────────────────────────────────────────────────────────────────────────

    private buildPayload(): ProductSavePayload {
        const v = this.form.getRawValue();
        const base = {
            name: v.name,
            description: v.description,
            productCategoryId: v.productCategoryId,
            supplyPrice: v.supplyPrice,
            margin: v.margin,
            imageUrl: v.imageUrl ?? "",
            isActive: v.isActive,
        };
        if (this.hasOptions) {
            return { ...base, options: this.editor.payloadOptions(), variants: this.editor.payloadVariants() };
        }
        return {
            ...base,
            options: [],
            variants: [
                {
                    ...(this.defaultVariant.id !== undefined && { id: this.defaultVariant.id }),
                    values: {},
                    sku: (v.sku ?? "").trim() || null,
                    supplyPrice: null,
                    margin: null,
                    stock: v.stock ?? 0,
                    ...(this.defaultVariant.stockBefore !== undefined && { stockBefore: this.defaultVariant.stockBefore }),
                    imageUrl: null,
                    isActive: true,
                },
            ],
        };
    }

    submit() {
        if (!this.canSave) {
            this.form.markAllAsTouched();
            return;
        }
        const payload = this.buildPayload();

        // Warn when stock goes to 0 on a saved product: it may be in customers' carts
        const zeroRows = this.hasOptions ? this.editor.rowsSetToZero() : [];
        const simpleToZero = !this.hasOptions && payload.variants[0].stock === 0 && (this.originalStock ?? 0) > 0;
        if (this.mode === "edit" && this.editingId !== null && (simpleToZero || zeroRows.length > 0)) {
            this.pendingSavePayload = payload;
            this.stockZeroCartCount = 0;
            this.stockZeroVariantCount = zeroRows.length;
            this.stockZeroLoading = true;
            this.showStockZeroWarning = true;
            this.adminProductsService
                .getCartCount(this.editingId)
                .pipe(take(1))
                .subscribe({
                    next: (res) => {
                        this.stockZeroCartCount = this.hasOptions
                            ? zeroRows.reduce((sum, r) => sum + (res.byVariant[r.id!] ?? 0), 0)
                            : res.cartCount;
                        this.stockZeroLoading = false;
                    },
                    error: () => {
                        this.stockZeroLoading = false;
                        this.showStockZeroWarning = false;
                        this.toastService.show("Failed to fetch cart info", "error");
                    },
                });
            return;
        }
        this.executeSave(payload);
    }

    confirmStockZeroSave() {
        this.showStockZeroWarning = false;
        if (this.pendingSavePayload) {
            this.executeSave(this.pendingSavePayload);
            this.pendingSavePayload = null;
        }
    }

    cancelStockZeroSave() {
        this.showStockZeroWarning = false;
        this.pendingSavePayload = null;
    }

    // 409 STOCK_CHANGED: orders came in while the form was open. Either take the current stock of those
    // variants, or keep the admin's values; then save again.
    resolveStockConflict(useCurrent: boolean) {
        const conflict = this.stockConflict;
        if (!conflict) return;
        this.stockConflict = null;
        if (this.hasOptions) {
            this.editor.applyCurrentStock(conflict.variants, useCurrent);
        } else {
            const current = conflict.variants[0];
            this.defaultVariant.stockBefore = current.stock;
            if (useCurrent) this.form.get("stock")?.setValue(current.stock);
        }
        this.executeSave(this.buildPayload());
    }

    conflictLabel(values: Record<string, string>): string {
        return Object.values(values).join(" / ") || "Stock";
    }

    private executeSave(payload: ProductSavePayload) {
        this.saving = true;
        const call =
            this.mode === "edit" && this.editingId !== null
                ? this.adminProductsService.updateProduct(this.editingId, payload)
                : this.adminProductsService.createProduct(payload);

        call.pipe(take(1)).subscribe({
            next: (product) => {
                this.saving = false;
                this.toastService.show(this.mode === "edit" ? "Product updated" : "Product created", "success");
                this.form.markAsPristine();
                this.catalogDirty = false;
                this.doClose();
                this.saved.emit(product);
            },
            error: (err) => {
                this.saving = false;
                const body = err?.error ?? {};
                if (err?.status === 409 && body.code === "STOCK_CHANGED") {
                    this.stockConflict = body as StockChangedConflict;
                    return;
                }
                // 409 SKU_TAKEN and 400 validation messages come from the backend and say what to fix
                this.toastService.show(body.message ?? "Failed to save product", "error");
            },
        });
    }

    onImageError(event: Event) {
        (event.target as HTMLImageElement).src = "https://placehold.co/400x300?text=No+Image";
    }

    private buildForm(product?: AdminProduct, sku = "") {
        this.subs.forEach((s) => s.unsubscribe());

        const initialStock = product?.stock ?? null;
        const forceInactive = initialStock === 0 || product?.ProductCategory?.isActive === false;
        this.autoDeactivated = false; // set only when the lock itself switches an active product off

        this.form = this.fb.group({
            name: [product ? (this.mode === "copy" ? product.name + " (Copy)" : product.name) : "", Validators.required],
            description: [product?.description ?? "", Validators.required],
            productCategoryId: [product?.productCategoryId ?? null, Validators.required],
            supplyPrice: [product ? Number(product.supplyPrice) : null, [Validators.required, Validators.min(0.01)]],
            margin: [product ? Number(product.margin) : 0, [Validators.required, Validators.min(0)]],
            // Product without options only (with options, stock and SKU are per variant)
            stock: [this.mode === "copy" ? 0 : initialStock, [Validators.min(0)]],
            sku: [this.mode === "copy" ? "" : sku, [Validators.pattern(/^[A-Za-z0-9._-]{0,64}$/)]],
            imageUrl: [product?.imageUrl ?? "", this.mode !== "edit" ? [Validators.required] : []],
            isActive: [{ value: forceInactive ? false : (product?.isActive ?? true), disabled: forceInactive }],
        });

        this.subs = [
            this.form.get("stock")!.valueChanges.subscribe(() => this.syncIsActiveState()),
            this.form.get("productCategoryId")!.valueChanges.subscribe(() => this.syncIsActiveState()),
        ];
    }

    // Inactive and locked while the category is inactive or there is no stock to sell
    // When the lock switched it off (it was on), unlocking switches it back on: e.g. a new product whose
    // variants start with stock 0 becomes active again once stock is entered.
    private syncIsActiveState() {
        const isActiveCtrl = this.form?.get("isActive");
        if (!isActiveCtrl || this.loading) return;
        if (this.selectedCategoryIsInactive || this.totalStock === 0) {
            if (!isActiveCtrl.disabled && isActiveCtrl.value === true) this.autoDeactivated = true;
            isActiveCtrl.setValue(false, { emitEvent: false });
            isActiveCtrl.disable({ emitEvent: false });
        } else if (isActiveCtrl.disabled) {
            isActiveCtrl.enable({ emitEvent: false });
            if (this.autoDeactivated) isActiveCtrl.setValue(true, { emitEvent: false });
            this.autoDeactivated = false;
        }
    }

    get lockReason(): string | null {
        if (this.selectedCategoryIsInactive) return "category inactive";
        if (this.totalStock === 0) return "no stock";
        return null;
    }

    private doClose() {
        this.skipDirtyCheck = true;
        this.visible = false;
        setTimeout(() => {
            this.skipDirtyCheck = false;
        }, 100);
    }

    ngOnDestroy() {
        this.subs.forEach((s) => s.unsubscribe());
    }
}
