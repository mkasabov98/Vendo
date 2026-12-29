import { AfterViewInit, Component, OnDestroy, OnInit, ViewChild } from "@angular/core";
import { ActivatedRoute, Router } from "@angular/router";
import { ProductFormComponent } from "./product-form/product-form.component";
import { FormsModule } from "@angular/forms";
import { CurrencyPipe, DatePipe } from "@angular/common";
import { debounceTime, distinctUntilChanged, Subject, take, takeUntil } from "rxjs";
import { ButtonModule } from "primeng/button";
import { SelectModule } from "primeng/select";
import { MultiSelectModule } from "primeng/multiselect";
import { InputNumberModule } from "primeng/inputnumber";
import { TableModule, Table, TableLazyLoadEvent } from "primeng/table";
import { TagModule } from "primeng/tag";
import { InputTextModule } from "primeng/inputtext";
import { IconFieldModule } from "primeng/iconfield";
import { InputIconModule } from "primeng/inputicon";
import { TooltipModule } from "primeng/tooltip";
import { DialogModule } from "primeng/dialog";
import { AdminProductsService } from "../services/admin-products.service";
import { AdminCategoriesService } from "../services/admin-categories.service";
import { AdminProduct, AdminProductsParams, AdminVariant } from "../models/admin-products.models";
import { ToastService } from "../../shared/services/toast.service";
import { ExportButtonComponent } from "../shared/export-button/export-button.component";
import { ImportDialogComponent } from "../shared/import-dialog/import-dialog.component";
import { ImportResult } from "../models/import.models";
import { ProductsImportSummary, StockImportSummary } from "../models/admin-products.models";
import { stockChangeTable, stockSummaryLines } from "./stock-import-summary";
import { productsSummaryLines, productsTable } from "./products-import-summary";
import { SplitButtonModule } from "primeng/splitbutton";
import { blobErrorMessage, saveResponse } from "../../shared/utils/download";
import { MenuModule, Menu } from "primeng/menu";
import { CheckboxModule } from "primeng/checkbox";
import { MenuItem } from "primeng/api";
import { getInventorySeverity } from "../../shared/utils/stock.utils";

@Component({
    selector: "app-admin-products",
    standalone: true,
    imports: [
        FormsModule,
        CurrencyPipe,
        DatePipe,
        ButtonModule,
        SelectModule,
        MultiSelectModule,
        TableModule,
        TagModule,
        InputTextModule,
        InputNumberModule,
        IconFieldModule,
        InputIconModule,
        TooltipModule,
        DialogModule,
        ProductFormComponent,
        ExportButtonComponent,
        ImportDialogComponent,
        MenuModule,
        SplitButtonModule,
        CheckboxModule,
    ],
    templateUrl: "./products.component.html",
    styleUrl: "./products.component.scss",
})
export class AdminProductsComponent implements OnInit, AfterViewInit, OnDestroy {
    @ViewChild("dt") dt!: Table;
    @ViewChild(ProductFormComponent) productForm!: ProductFormComponent;

    products: AdminProduct[] = [];
    totalRecords = 0;
    loading = true;
    selectedProducts: AdminProduct[] = [];

    pageNumber = 0;
    itemsPerPage = 20;

    searchString = "";
    selectedCategories: number[] = [];
    sortBy = "createdAt";
    sortDir: "asc" | "desc" = "desc";
    status = "all";
    stockFilter = "all";

    categoryOptions: { label: string; value: number }[] = [];

    readonly sortByOptions = [
        { label: "Created Date", value: "createdAt" },
        { label: "Updated Date", value: "updatedAt" },
        { label: "Name", value: "name" },
        { label: "Final Price", value: "finalPrice" },
        { label: "Supply Price", value: "supplyPrice" },
        { label: "Margin", value: "margin" },
        { label: "Stock", value: "stock" },
        { label: "Reviews", value: "reviews" },
        { label: "Rating", value: "rating" },
    ];

    readonly statusOptions = [
        { label: "All", value: "all" },
        { label: "Active", value: "active" },
        { label: "Inactive", value: "inactive" },
    ];

    readonly stockFilterOptions = [
        { label: "All Levels", value: "all" },
        { label: "In Stock", value: "instock" },
        { label: "Low Stock", value: "lowstock" },
        { label: "Out of Stock", value: "outofstock" },
        { label: "Has low-stock variants", value: "lowvariants" },
        { label: "Has sold-out variants", value: "soldoutvariants" },
    ];

    // Expanded rows: a product's variants, loaded on first expand (PART2 Phase 4)
    expandedRows: Record<number, boolean> = {};
    variantsOf: Record<number, AdminVariant[] | "loading" | "error"> = {};

    showSelectionWarning = false;
    private pendingAction: (() => void) | null = null;

    showDeleteConfirm = false;
    deletingProduct: AdminProduct | null = null;
    deleteCartCount = 0;
    deleteLoading = false;

    showBulkDeleteConfirm = false;
    bulkDeleteLoading = false;

    showBulkStockUpdate = false;
    bulkStockValue: number | null = null;
    bulkStockLoading = false;

    showBulkActivateConfirm = false;
    bulkActivateLoading = false;

    // Bulk stock applies to products without options only (the backend skips the others)
    get selectedWithOptions(): number {
        return this.selectedProducts.filter((p) => p.hasOptions).length;
    }

    get bulkActivateEligible(): AdminProduct[] {
        return this.selectedProducts.filter((p) => p.stock > 0 && p.ProductCategory?.isActive !== false);
    }

    get bulkActivateSkippedStock(): number {
        return this.selectedProducts.filter((p) => p.stock === 0).length;
    }

    get bulkActivateSkippedCategory(): number {
        return this.selectedProducts.filter((p) => p.stock > 0 && p.ProductCategory?.isActive === false).length;
    }

    get canBulkActivate(): boolean {
        return this.bulkActivateEligible.length > 0;
    }

    get bulkActivateTooltip(): string {
        const skippedStock = this.bulkActivateSkippedStock;
        const skippedCat = this.bulkActivateSkippedCategory;
        const reasons: string[] = [];
        if (skippedStock > 0) reasons.push(`${skippedStock} with 0 stock`);
        if (skippedCat > 0) reasons.push(`${skippedCat} in inactive categor${skippedCat === 1 ? "y" : "ies"}`);
        if (reasons.length === 0) return "Set selected products to active";
        if (this.bulkActivateEligible.length === 0) return `Cannot activate: ${reasons.join(", ")}`;
        return `${reasons.join(", ")} will be skipped`;
    }

    private searchSubject = new Subject<string>();
    private destroy$ = new Subject<void>();

    constructor(
        private adminProductsService: AdminProductsService,
        private adminCategoriesService: AdminCategoriesService,
        private toastService: ToastService,
        private route: ActivatedRoute,
        private router: Router,
    ) {}

    ngOnInit() {
        // Links from the dashboard: ?stockFilter=lowvariants (before the table's first load)
        const stock = this.route.snapshot.queryParamMap.get("stockFilter");
        if (stock && this.stockFilterOptions.some((o) => o.value === stock)) this.stockFilter = stock;

        this.adminCategoriesService
            .getCategories()
            .pipe(take(1))
            .subscribe({
                next: (cats) => {
                    this.categoryOptions = cats.map((c) => ({
                        label: c.isActive ? c.categoryName : `${c.categoryName} (Inactive)`,
                        value: c.id,
                    }));
                },
                error: () => this.toastService.show("Failed to load categories", "error"),
            });

        this.searchSubject.pipe(debounceTime(400), distinctUntilChanged(), takeUntil(this.destroy$)).subscribe(() => this.resetAndLoad());
    }

    // ?edit=<productId>[&variant=<variantId>] (dashboard low-stock rows): opens the product form on that product
    // (and variant), then clears the URL
    ngAfterViewInit() {
        const id = Number(this.route.snapshot.queryParamMap.get("edit"));
        const variant = Number(this.route.snapshot.queryParamMap.get("variant")) || null;
        const hasParams = this.route.snapshot.queryParamMap.keys.length > 0;
        if (hasParams) this.router.navigate([], { relativeTo: this.route, queryParams: {}, replaceUrl: true });
        if (!Number.isInteger(id) || id <= 0) return;
        this.adminProductsService
            .getProduct(id)
            .pipe(take(1))
            .subscribe({
                next: (product) => this.productForm.open("edit", product, variant),
                error: () => this.toastService.show("That product could not be loaded", "error"),
            });
    }

    onRowExpand(event: { data: AdminProduct }) {
        const id = event.data.id;
        if (Array.isArray(this.variantsOf[id])) return;
        this.variantsOf[id] = "loading";
        this.adminProductsService
            .getProduct(id)
            .pipe(take(1))
            .subscribe({
                next: (doc) => (this.variantsOf[id] = doc.variants),
                error: () => (this.variantsOf[id] = "error"),
            });
    }

    variantList(id: number): AdminVariant[] {
        const v = this.variantsOf[id];
        return Array.isArray(v) ? v : [];
    }

    soldOut(product: AdminProduct): number {
        return Number(product.soldOutVariantCount ?? 0);
    }

    onLazyLoad(event: TableLazyLoadEvent) {
        this.pageNumber = Math.floor((event.first ?? 0) / (event.rows ?? this.itemsPerPage));
        this.itemsPerPage = event.rows ?? this.itemsPerPage;
        this.loadProducts();
    }

    // The filters of the last load, i.e. what the table shows (most filters only apply on "Apply")
    private appliedFilters: Omit<AdminProductsParams, "pageNumber" | "itemsPerPage"> | null = null;

    private currentFilters(): Omit<AdminProductsParams, "pageNumber" | "itemsPerPage"> {
        const filters: Omit<AdminProductsParams, "pageNumber" | "itemsPerPage"> = {
            sortBy: this.sortBy,
            sortDir: this.sortDir,
            status: this.status as AdminProductsParams["status"],
            stockFilter: this.stockFilter as AdminProductsParams["stockFilter"],
        };
        if (this.searchString.trim()) filters.searchString = this.searchString.trim();
        if (this.selectedCategories?.length) filters.categories = this.selectedCategories.join(",");
        return filters;
    }

    // Arrow function: the export button calls it on click
    readonly exportRequest = () => this.adminProductsService.exportProducts(this.appliedFilters ?? this.currentFilters());

    // ── Stock sheet (EXCEL-TEMPLATES-PLAN.md Phase 5) ───────────────────────────────────────────
    stockMenuItems: MenuItem[] = [];
    stockDownloading = false;
    showStockImport = false;
    overwriteChangedStock = false;

    openStockMenu(menu: Menu, event: Event) {
        const selected = this.selectedProducts.length;
        this.stockMenuItems = [
            {
                label: selected ? `Download stock sheet (${selected} selected)` : "Download stock sheet",
                icon: "pi pi-download",
                title: selected ? "The selected products" : "Every product matching the filters",
                command: () => this.downloadStockSheet(),
            },
            { label: "Upload stock sheet", icon: "pi pi-upload", command: () => this.openStockImport() },
        ];
        menu.toggle(event);
    }

    downloadStockSheet() {
        if (this.stockDownloading) return;
        this.stockDownloading = true;
        const ids = this.selectedProducts.map((p) => p.id);
        this.adminProductsService
            .downloadStockSheet(this.appliedFilters ?? this.currentFilters(), ids)
            .pipe(take(1))
            .subscribe({
                next: (res) => {
                    this.stockDownloading = false;
                    saveResponse(res, "stock.xlsx");
                },
                error: async (err) => {
                    this.stockDownloading = false;
                    this.toastService.show(await blobErrorMessage(err, "The stock sheet could not be downloaded."), "error");
                },
            });
    }

    openStockImport() {
        this.overwriteChangedStock = false;
        this.showStockImport = true;
    }

    // Arrow functions: called by the import dialog
    readonly uploadStockSheet = (file: File, dryRun: boolean) => this.adminProductsService.importStockSheet(file, dryRun, this.overwriteChangedStock);
    readonly describeStockImport = (result: ImportResult) => stockSummaryLines(result as ImportResult<StockImportSummary>);
    readonly stockImportDetails = (result: ImportResult) => stockChangeTable(result as ImportResult<StockImportSummary>);

    onStockImported(result: ImportResult) {
        const changes = (result as ImportResult<StockImportSummary>).summary.changes;
        this.toastService.show(changes ? `Stock updated for ${changes} variant${changes === 1 ? "" : "s"}` : "Nothing to change", "success");
        this.loadProducts();
    }

    // ── Products from Excel (EXCEL-TEMPLATES-PLAN.md Phase 7) ────────────────────────────────────
    readonly newProductItems: MenuItem[] = [{ label: "Import from Excel", icon: "pi pi-file-import", command: () => this.openProductsImport() }];
    showProductsImport = false;
    templateCategoryId: number | null = null;
    createInactive = true; // review before publishing
    skipExisting = false;

    openProductsImport() {
        this.createInactive = true;
        this.skipExisting = false;
        this.showProductsImport = true;
    }

    get productsImportOptionsKey(): string {
        return `${this.createInactive}|${this.skipExisting}`;
    }

    // Arrow functions: called by the import dialog
    readonly productsTemplateRequest = () => this.adminProductsService.productsTemplate(this.templateCategoryId);
    readonly uploadProducts = (file: File, dryRun: boolean) =>
        this.adminProductsService.importProducts(file, { dryRun, createInactive: this.createInactive, skipExisting: this.skipExisting });
    readonly describeProductsImport = (result: ImportResult) => productsSummaryLines(result as ImportResult<ProductsImportSummary>);
    readonly productsImportDetails = (result: ImportResult) => productsTable(result as ImportResult<ProductsImportSummary>);

    onProductsImported(result: ImportResult) {
        const created = (result as ImportResult<ProductsImportSummary>).summary.created.length;
        this.toastService.show(created ? `${created} product${created === 1 ? "" : "s"} created` : "No products created", "success");
        // The new products first
        this.sortBy = "createdAt";
        this.sortDir = "desc";
        this.resetAndLoad();
    }

    loadProducts() {
        this.loading = true;
        this.appliedFilters = this.currentFilters();
        const params: AdminProductsParams = { pageNumber: this.pageNumber, itemsPerPage: this.itemsPerPage, ...this.appliedFilters };

        this.adminProductsService
            .getProducts(params)
            .pipe(take(1))
            .subscribe({
                next: (res) => {
                    this.products = res.data;
                    this.expandedRows = {};
                    this.variantsOf = {}; // stock may have changed: load again on expand
                    this.totalRecords = res.meta.totalItems;
                    this.selectedProducts = [];
                    this.loading = false;
                },
                error: () => {
                    this.loading = false;
                    this.toastService.show("Failed to load products", "error");
                },
            });
    }

    onSearchChange(value: string) {
        this.searchSubject.next(value);
    }

    applyFilters() {
        this.withSelectionCheck(() => this.resetAndLoad());
    }

    toggleSortDir() {
        this.withSelectionCheck(() => {
            this.sortDir = this.sortDir === "asc" ? "desc" : "asc";
            this.resetAndLoad();
        });
    }

    clearAll() {
        this.searchString = "";
        this.selectedCategories = [];
        this.sortBy = "createdAt";
        this.sortDir = "desc";
        this.status = "all";
        this.stockFilter = "all";
        this.selectedProducts = [];
        this.resetAndLoad();
    }

    onCategoriesClear() {
        this.selectedCategories = [];
    }

    onStockFilterClear() {
        this.stockFilter = "all";
    }

    onStatusClear() {
        this.status = "all";
    }

    confirmSelectionWarning() {
        this.selectedProducts = [];
        this.pendingAction?.();
        this.pendingAction = null;
        this.showSelectionWarning = false;
    }

    cancelSelectionWarning() {
        this.pendingAction = null;
        this.showSelectionWarning = false;
    }

    get hasActiveFilters(): boolean {
        return !!(
            this.searchString ||
            this.selectedCategories?.length ||
            this.sortBy !== "createdAt" ||
            this.sortDir !== "desc" ||
            this.status !== "all" ||
            this.stockFilter !== "all"
        );
    }

    private withSelectionCheck(action: () => void) {
        if (this.selectedProducts.length > 0) {
            this.pendingAction = action;
            this.showSelectionWarning = true;
        } else {
            action();
        }
    }

    openCreate() {
        this.productForm.open("create");
    }
    openEdit(product: AdminProduct) {
        this.productForm.open("edit", product);
    }
    // A variant sub-row: the form opens on the product with that variant scrolled to, highlighted and focused
    openEditVariant(product: AdminProduct, variantId: number) {
        this.productForm.open("edit", product, variantId);
    }
    openCopy(product: AdminProduct) {
        this.productForm.open("copy", product);
    }
    onProductSaved() {
        this.resetAndLoad();
    }

    openDeleteConfirm(product: AdminProduct) {
        this.deletingProduct = product;
        this.deleteCartCount = 0;
        this.deleteLoading = true;
        this.showDeleteConfirm = true;
        this.adminProductsService
            .getCartCount(product.id)
            .pipe(take(1))
            .subscribe({
                next: (res) => {
                    this.deleteCartCount = res.cartCount;
                    this.deleteLoading = false;
                },
                error: () => {
                    this.deleteLoading = false;
                    this.showDeleteConfirm = false;
                    this.toastService.show("Failed to fetch cart info", "error");
                },
            });
    }

    confirmDelete() {
        if (!this.deletingProduct) return;
        this.deleteLoading = true;
        this.adminProductsService
            .deactivateProduct(this.deletingProduct.id)
            .pipe(take(1))
            .subscribe({
                next: () => {
                    this.deleteLoading = false;
                    this.showDeleteConfirm = false;
                    this.deletingProduct = null;
                    this.toastService.show("Product deactivated", "success");
                    this.resetAndLoad();
                },
                error: () => {
                    this.deleteLoading = false;
                    this.toastService.show("Failed to deactivate product", "error");
                },
            });
    }

    cancelDelete() {
        this.showDeleteConfirm = false;
        this.deletingProduct = null;
        this.deleteCartCount = 0;
    }

    openBulkDeleteConfirm() {
        this.showBulkDeleteConfirm = true;
    }

    confirmBulkDelete() {
        this.bulkDeleteLoading = true;
        const ids = this.selectedProducts.map((p) => p.id);
        this.adminProductsService
            .bulkUpdateProducts(ids, { isActive: false })
            .pipe(take(1))
            .subscribe({
                next: () => {
                    this.bulkDeleteLoading = false;
                    this.showBulkDeleteConfirm = false;
                    this.toastService.show(`${ids.length} product(s) deactivated`, "success");
                    this.selectedProducts = [];
                    this.resetAndLoad();
                },
                error: () => {
                    this.bulkDeleteLoading = false;
                    this.toastService.show("Failed to deactivate products", "error");
                },
            });
    }

    cancelBulkDelete() {
        this.showBulkDeleteConfirm = false;
    }

    openBulkStockUpdate() {
        this.bulkStockValue = null;
        this.showBulkStockUpdate = true;
    }

    confirmBulkStockUpdate() {
        if (this.bulkStockValue === null || this.bulkStockValue < 0) return;
        this.bulkStockLoading = true;
        const ids = this.selectedProducts.map((p) => p.id);
        const update: Record<string, unknown> = { stock: this.bulkStockValue };
        if (this.bulkStockValue === 0) update["isActive"] = false;
        this.adminProductsService
            .bulkUpdateProducts(ids, update)
            .pipe(take(1))
            .subscribe({
                next: (res) => {
                    this.bulkStockLoading = false;
                    this.showBulkStockUpdate = false;
                    const skipped = res.skipped?.length ?? 0;
                    this.toastService.show(
                        skipped > 0
                            ? `Stock updated for ${res.updated} product(s). ${skipped} with options skipped: set their stock per variant.`
                            : `Stock updated for ${res.updated} product(s)`,
                        skipped > 0 ? "warn" : "success",
                    );
                    this.selectedProducts = [];
                    this.resetAndLoad();
                },
                error: () => {
                    this.bulkStockLoading = false;
                    this.toastService.show("Failed to update stock", "error");
                },
            });
    }

    cancelBulkStockUpdate() {
        this.showBulkStockUpdate = false;
    }

    openBulkActivateConfirm() {
        this.showBulkActivateConfirm = true;
    }

    confirmBulkActivate() {
        this.bulkActivateLoading = true;
        const eligible = this.bulkActivateEligible;
        const ids = eligible.map((p) => p.id);
        const totalSelected = this.selectedProducts.length;
        this.adminProductsService
            .bulkUpdateProducts(ids, { isActive: true })
            .pipe(take(1))
            .subscribe({
                next: () => {
                    this.bulkActivateLoading = false;
                    this.showBulkActivateConfirm = false;
                    const skipped = totalSelected - ids.length;
                    const msg = skipped > 0 ? `${ids.length} product(s) set to active, ${skipped} skipped` : `${ids.length} product(s) set to active`;
                    this.toastService.show(msg, "success");
                    this.selectedProducts = [];
                    this.resetAndLoad();
                },
                error: () => {
                    this.bulkActivateLoading = false;
                    this.toastService.show("Failed to activate products", "error");
                },
            });
    }

    cancelBulkActivate() {
        this.showBulkActivateConfirm = false;
    }

    stockSeverity(stock: number) {
        return getInventorySeverity(stock);
    }

    stockLabel(stock: number): string {
        return `${stock}`;
    }

    onImageError(event: Event) {
        (event.target as HTMLImageElement).src = "https://s13emagst.akamaized.net/products/92844/92843211/images/res_dbe5508e65ad2167a08d5b3d0dc6b4fd.jpg";
    }

    private resetAndLoad() {
        this.pageNumber = 0;
        if (this.dt) this.dt.first = 0;
        this.loadProducts();
    }

    ngOnDestroy() {
        this.destroy$.next();
        this.destroy$.complete();
    }
}
