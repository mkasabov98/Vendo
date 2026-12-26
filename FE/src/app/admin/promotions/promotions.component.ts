import { Component, OnDestroy, OnInit, ViewChild } from "@angular/core";
import { CurrencyPipe, DatePipe } from "@angular/common";
import { FormsModule } from "@angular/forms";
import { Router } from "@angular/router";
import { Subject, debounceTime, take, takeUntil } from "rxjs";
import { TableLazyLoadEvent, TableModule } from "primeng/table";
import { ButtonModule } from "primeng/button";
import { TagModule } from "primeng/tag";
import { SelectModule } from "primeng/select";
import { InputTextModule } from "primeng/inputtext";
import { IconFieldModule } from "primeng/iconfield";
import { InputIconModule } from "primeng/inputicon";
import { TooltipModule } from "primeng/tooltip";
import { MenuModule } from "primeng/menu";
import { DialogModule } from "primeng/dialog";
import { ProgressBarModule } from "primeng/progressbar";
import { MenuItem } from "primeng/api";
import { AdminPromotion, AdminPromotionsParams, PROMOTION_STATUS_LABEL, PROMOTION_STATUS_SEVERITY, PromotionStatus } from "../models/admin-promotions.models";
import { AdminPromotionsService } from "../services/admin-promotions.service";
import { ToastService } from "../../shared/services/toast.service";
import { PromotionFormComponent } from "./promotion-form/promotion-form.component";
import { promotionConditions, promotionValue } from "./promotion-format";

// Admin → Promotions: list with status chips, filters, usage and actions (PROMOTIONS-PLAN.md 7 / Stage 6).
@Component({
    selector: "app-admin-promotions",
    standalone: true,
    imports: [
        FormsModule,
        CurrencyPipe,
        DatePipe,
        TableModule,
        ButtonModule,
        TagModule,
        SelectModule,
        InputTextModule,
        IconFieldModule,
        InputIconModule,
        TooltipModule,
        MenuModule,
        DialogModule,
        ProgressBarModule,
        PromotionFormComponent,
    ],
    templateUrl: "./promotions.component.html",
    styleUrl: "./promotions.component.scss",
})
export class AdminPromotionsComponent implements OnInit, OnDestroy {
    @ViewChild(PromotionFormComponent) form?: PromotionFormComponent;

    promotions: AdminPromotion[] = [];
    loading = false;
    totalRecords = 0;
    itemsPerPage = 20;
    pageNumber = 1;
    statusCounts: Partial<Record<PromotionStatus, number>> = {};

    status: PromotionStatus | "all" = "all";
    kind: "all" | "shared" | "personal" = "all";
    type: "all" | "percent" | "fixed" = "all";
    search = "";
    sortBy: NonNullable<AdminPromotionsParams["sortBy"]> = "createdAt";
    sortDir: "asc" | "desc" = "desc";

    menuItems: MenuItem[] = [];
    confirm: { title: string; text: string; action: string; severity: "danger" | "warn" | "primary"; run: () => void } | null = null;
    confirmBusy = false;

    readonly statusLabel = PROMOTION_STATUS_LABEL;
    readonly statusSeverity = PROMOTION_STATUS_SEVERITY;
    readonly value = promotionValue;
    readonly conditions = promotionConditions;
    readonly statusChips: (PromotionStatus | "all")[] = ["all", "active", "scheduled", "paused", "draft", "exhausted", "expired", "archived"];
    readonly kindOptions = [
        { label: "All codes", value: "all" },
        { label: "Shared codes", value: "shared" },
        { label: "Personal codes", value: "personal" },
    ];
    readonly typeOptions = [
        { label: "All types", value: "all" },
        { label: "Percentage", value: "percent" },
        { label: "Fixed amount", value: "fixed" },
    ];
    readonly sortOptions = [
        { label: "Newest", value: "createdAt" },
        { label: "Name", value: "name" },
        { label: "Uses", value: "used" },
        { label: "Revenue", value: "revenue" },
        { label: "End date", value: "endsAt" },
    ];

    private search$ = new Subject<string>();
    private destroy$ = new Subject<void>();

    constructor(
        private promotionsService: AdminPromotionsService,
        private toastService: ToastService,
        private router: Router,
    ) {}

    ngOnInit(): void {
        this.search$.pipe(debounceTime(300), takeUntil(this.destroy$)).subscribe(() => {
            this.pageNumber = 1;
            this.load();
        });
    }

    ngOnDestroy(): void {
        this.destroy$.next();
        this.destroy$.complete();
    }

    get allCount(): number {
        return Object.entries(this.statusCounts)
            .filter(([s]) => s !== "archived")
            .reduce((sum, [, n]) => sum + (n ?? 0), 0);
    }

    statusText(p: AdminPromotion): string {
        return PROMOTION_STATUS_LABEL[p.status];
    }

    statusSev(p: AdminPromotion) {
        return PROMOTION_STATUS_SEVERITY[p.status];
    }

    chipCount(s: PromotionStatus | "all"): number {
        return s === "all" ? this.allCount : (this.statusCounts[s] ?? 0);
    }

    onLazyLoad(event: TableLazyLoadEvent) {
        this.itemsPerPage = event.rows ?? this.itemsPerPage;
        this.pageNumber = Math.floor((event.first ?? 0) / this.itemsPerPage) + 1;
        this.load();
    }

    load() {
        this.loading = true;
        this.promotionsService
            .list({
                status: this.status,
                kind: this.kind,
                type: this.type,
                search: this.search.trim() || undefined,
                sortBy: this.sortBy,
                sortDir: this.sortDir,
                pageNumber: this.pageNumber,
                itemsPerPage: this.itemsPerPage,
            })
            .pipe(take(1))
            .subscribe({
                next: (res) => {
                    this.promotions = res.data;
                    this.totalRecords = res.meta.totalItems;
                    this.statusCounts = res.meta.statusCounts;
                    this.loading = false;
                },
                error: () => {
                    this.loading = false;
                    this.toastService.show("Failed to load promotions", "error");
                },
            });
    }

    setStatus(s: PromotionStatus | "all") {
        this.status = s;
        this.pageNumber = 1;
        this.load();
    }

    onSearchChange(v: string) {
        this.search$.next(v);
    }

    onFilterChange() {
        this.pageNumber = 1;
        this.load();
    }

    toggleSortDir() {
        this.sortDir = this.sortDir === "asc" ? "desc" : "asc";
        this.load();
    }

    openCreate() {
        this.form?.open("create");
    }

    openEdit(p: AdminPromotion, event?: Event) {
        event?.stopPropagation();
        this.form?.open("edit", p);
    }

    openDetail(p: AdminPromotion) {
        this.router.navigate(["/admin/promotions", p.id]);
    }

    onSaved(p: AdminPromotion) {
        this.load();
        if (this.form?.mode === "create") this.router.navigate(["/admin/promotions", p.id]);
    }

    usagePercent(p: AdminPromotion): number {
        return p.totalLimit ? Math.min(100, Math.round((p.usage.used / p.totalLimit) * 100)) : 0;
    }

    // Row "⋮" menu: only the actions that make sense for the promotion's state
    openMenu(p: AdminPromotion, menu: { toggle: (e: Event) => void }, event: Event) {
        event.stopPropagation();
        const items: MenuItem[] = [{ label: "Edit", icon: "pi pi-pencil", command: () => this.openEdit(p) }];
        if (p.status === "draft") items.push({ label: "Publish", icon: "pi pi-send", command: () => this.run(p, "publish") });
        if (p.status !== "archived" && p.status !== "draft") {
            items.push(
                p.isPaused
                    ? { label: "Resume", icon: "pi pi-play", command: () => this.run(p, "resume") }
                    : {
                          label: "Pause",
                          icon: "pi pi-pause",
                          command: () =>
                              this.ask(p, "Pause promotion?", `Customers can no longer use ${this.codeLabel(p)} until you resume it.`, "Pause", "warn", () => this.run(p, "pause")),
                      },
            );
        }
        items.push({ label: "Duplicate", icon: "pi pi-copy", command: () => this.run(p, "duplicate") });
        if (!p.isSystem && p.status !== "archived") {
            items.push({
                label: "Archive",
                icon: "pi pi-inbox",
                command: () =>
                    this.ask(p, "Archive promotion?", `${this.codeLabel(p)} stops working and the promotion moves to Archived. Order history is kept.`, "Archive", "warn", () =>
                        this.run(p, "archive"),
                    ),
            });
        }
        if (!p.isSystem && p.usage.used === 0 && p.usage.paidOrders === 0) {
            items.push({
                label: "Delete",
                icon: "pi pi-trash",
                styleClass: "menu-danger",
                command: () => this.ask(p, "Delete promotion?", `"${p.name}" and its codes will be removed. This cannot be undone.`, "Delete", "danger", () => this.remove(p)),
            });
        }
        this.menuItems = items;
        menu.toggle(event);
    }

    codeLabel(p: AdminPromotion): string {
        return p.codeKind === "shared" ? (p.code ?? "the code") : `the ${p.codePrefix ?? ""}… codes`;
    }

    private ask(p: AdminPromotion, title: string, text: string, action: string, severity: "danger" | "warn", run: () => void) {
        this.confirm = { title, text, action, severity, run };
    }

    runConfirm() {
        if (!this.confirm) return;
        const run = this.confirm.run;
        this.confirm = null;
        run();
    }

    private run(p: AdminPromotion, action: "publish" | "pause" | "resume" | "archive" | "duplicate") {
        this.promotionsService
            .action(p.id, action)
            .pipe(take(1))
            .subscribe({
                next: (res) => {
                    const done = { publish: "published", pause: "paused", resume: "resumed", archive: "archived", duplicate: "duplicated (draft)" }[action];
                    this.toastService.show(`"${action === "duplicate" ? p.name : res.name}" ${done}`, "success");
                    if (action === "duplicate") this.router.navigate(["/admin/promotions", res.id]);
                    else this.load();
                },
                error: (err) => this.toastService.show(err?.error?.message ?? `Failed to ${action} the promotion`, "error"),
            });
    }

    private remove(p: AdminPromotion) {
        this.promotionsService
            .delete(p.id)
            .pipe(take(1))
            .subscribe({
                next: () => {
                    this.toastService.show(`"${p.name}" deleted`, "success");
                    this.load();
                },
                error: (err) => this.toastService.show(err?.error?.message ?? "Failed to delete the promotion", "error"),
            });
    }
}
