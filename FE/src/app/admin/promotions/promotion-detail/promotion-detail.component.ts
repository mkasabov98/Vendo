import { Component, OnDestroy, OnInit, ViewChild } from "@angular/core";
import { CurrencyPipe, DatePipe } from "@angular/common";
import { FormsModule } from "@angular/forms";
import { ActivatedRoute, Router, RouterLink } from "@angular/router";
import { Subject, debounceTime, forkJoin, take, takeUntil } from "rxjs";
import { ButtonModule } from "primeng/button";
import { TagModule } from "primeng/tag";
import { ChartModule } from "primeng/chart";
import { TableLazyLoadEvent, TableModule } from "primeng/table";
import { SkeletonModule } from "primeng/skeleton";
import { DialogModule } from "primeng/dialog";
import { SelectModule } from "primeng/select";
import { InputTextModule } from "primeng/inputtext";
import { IconFieldModule } from "primeng/iconfield";
import { InputIconModule } from "primeng/inputicon";
import { AutoCompleteCompleteEvent, AutoCompleteModule } from "primeng/autocomplete";
import { TooltipModule } from "primeng/tooltip";
import {
    AdminPromotion,
    AUDIENCE_LABEL,
    IssueCodesResponse,
    PROMOTION_STATUS_LABEL,
    PROMOTION_STATUS_SEVERITY,
    PromotionCode,
    PromotionStats,
} from "../../models/admin-promotions.models";
import { AdminCustomer } from "../../models/admin-users.models";
import { AdminPromotionsService } from "../../services/admin-promotions.service";
import { AdminUsersService } from "../../services/admin-users.service";
import { ToastService } from "../../../shared/services/toast.service";
import { PromotionFormComponent } from "../promotion-form/promotion-form.component";
import { ExportButtonComponent } from "../../shared/export-button/export-button.component";
import { ImportDialogComponent } from "../../shared/import-dialog/import-dialog.component";
import { ImportResult } from "../../models/import.models";
import { CodesImportSummary } from "../../models/admin-promotions.models";
import { codesSummaryLines } from "./codes-import-summary";
import { blobErrorMessage, saveResponse } from "../../../shared/utils/download";
import { promotionConditions, promotionValue } from "../promotion-format";

const ORDER_STATUS: Record<number, { label: string; severity: "warn" | "info" | "success" | "secondary" | "danger" }> = {
    0: { label: "Pending", severity: "warn" },
    1: { label: "Paid", severity: "info" },
    2: { label: "Shipped", severity: "secondary" },
    3: { label: "Delivered", severity: "success" },
    4: { label: "Cancelled", severity: "danger" },
};

const SKIP_REASON: Record<string, string> = {
    not_found: "not found",
    not_a_customer: "not a customer",
    already_has_code: "already has a usable code",
};

// Admin → Promotions → one promotion: KPIs, uses per day, terms, recent orders and (personal
// promotions) the issued codes with "Issue codes to customers".
@Component({
    selector: "app-promotion-detail",
    standalone: true,
    imports: [
        FormsModule,
        CurrencyPipe,
        DatePipe,
        RouterLink,
        ButtonModule,
        TagModule,
        ChartModule,
        TableModule,
        SkeletonModule,
        DialogModule,
        SelectModule,
        InputTextModule,
        IconFieldModule,
        InputIconModule,
        AutoCompleteModule,
        TooltipModule,
        PromotionFormComponent,
        ExportButtonComponent,
        ImportDialogComponent,
    ],
    templateUrl: "./promotion-detail.component.html",
    styleUrl: "./promotion-detail.component.scss",
})
export class PromotionDetailComponent implements OnInit, OnDestroy {
    @ViewChild(PromotionFormComponent) form?: PromotionFormComponent;

    id = 0;
    promotion: AdminPromotion | null = null;
    stats: PromotionStats | null = null;
    loading = true;
    notFound = false;
    busy: string | null = null;
    confirm: { title: string; text: string; action: string; run: () => void } | null = null;

    chartData: unknown = null;
    chartOptions: unknown = null;

    // Codes (personal promotions)
    codes: PromotionCode[] = [];
    codesTotal = 0;
    codesLoading = false;
    codesPage = 1;
    codesPerPage = 10;
    codeSearch = "";
    codeStatus: "all" | "available" | "used" | "expired" = "all";
    readonly codeStatusOptions = [
        { label: "All codes", value: "all" },
        { label: "Available", value: "available" },
        { label: "Used", value: "used" },
        { label: "Expired", value: "expired" },
    ];

    // Issue dialog
    showIssue = false;
    customerSuggestions: AdminCustomer[] = [];
    selectedCustomers: AdminCustomer[] = [];
    issuing = false;
    issueResult: IssueCodesResponse | null = null;

    readonly statusLabel = PROMOTION_STATUS_LABEL;
    readonly statusSeverity = PROMOTION_STATUS_SEVERITY;
    readonly audienceLabel = AUDIENCE_LABEL;
    readonly orderStatus = ORDER_STATUS;
    readonly skipReason = SKIP_REASON;
    readonly value = promotionValue;
    readonly conditions = promotionConditions;

    private codeSearch$ = new Subject<void>();
    private destroy$ = new Subject<void>();

    constructor(
        private route: ActivatedRoute,
        private router: Router,
        private promotionsService: AdminPromotionsService,
        private usersService: AdminUsersService,
        private toastService: ToastService,
    ) {}

    ngOnInit(): void {
        this.initChartOptions();
        this.route.paramMap.pipe(takeUntil(this.destroy$)).subscribe((params) => {
            this.id = Number(params.get("id"));
            this.load();
        });
        this.codeSearch$.pipe(debounceTime(300), takeUntil(this.destroy$)).subscribe(() => {
            this.codesPage = 1;
            this.loadCodes();
        });
    }

    ngOnDestroy(): void {
        this.destroy$.next();
        this.destroy$.complete();
    }

    load() {
        this.loading = true;
        this.notFound = false;
        forkJoin({ promotion: this.promotionsService.get(this.id), stats: this.promotionsService.stats(this.id) })
            .pipe(take(1))
            .subscribe({
                next: ({ promotion, stats }) => {
                    this.promotion = promotion;
                    this.stats = stats;
                    this.buildChart(stats);
                    this.loading = false;
                    if (promotion.codeKind === "personal") this.loadCodes();
                },
                error: (err) => {
                    this.loading = false;
                    this.notFound = err?.status === 404;
                    if (!this.notFound) this.toastService.show("Failed to load the promotion", "error");
                },
            });
    }

    // ── Header actions ─────────────────────────────────────────────

    edit() {
        if (this.promotion) this.form?.open("edit", this.promotion);
    }

    onSaved() {
        this.load();
    }

    act(action: "publish" | "pause" | "resume" | "archive" | "duplicate") {
        const p = this.promotion;
        if (!p) return;
        const code = p.codeKind === "shared" ? p.code : `the ${p.codePrefix ?? ""}… codes`;
        if (action === "pause") {
            this.confirm = { title: "Pause promotion?", text: `Customers can no longer use ${code} until you resume it.`, action: "Pause", run: () => this.run(action) };
        } else if (action === "archive") {
            this.confirm = {
                title: "Archive promotion?",
                text: `${code} stops working and the promotion moves to Archived. Order history and stats are kept.`,
                action: "Archive",
                run: () => this.run(action),
            };
        } else {
            this.run(action);
        }
    }

    runConfirm() {
        const run = this.confirm?.run;
        this.confirm = null;
        run?.();
    }

    private run(action: "publish" | "pause" | "resume" | "archive" | "duplicate") {
        this.busy = action;
        this.promotionsService
            .action(this.id, action)
            .pipe(take(1))
            .subscribe({
                next: (res) => {
                    this.busy = null;
                    if (action === "duplicate") {
                        this.toastService.show(`Copy created as a draft: ${res.name}`, "success");
                        this.router.navigate(["/admin/promotions", res.id]);
                        return;
                    }
                    this.toastService.show({ publish: "Published", pause: "Paused", resume: "Resumed", archive: "Archived" }[action], "success");
                    this.load();
                },
                error: (err) => {
                    this.busy = null;
                    this.toastService.show(err?.error?.message ?? `Failed to ${action} the promotion`, "error");
                },
            });
    }

    async copyCode(code: string) {
        try {
            await navigator.clipboard.writeText(code);
            this.toastService.show(`${code} copied`, "success", 2500);
        } catch {
            this.toastService.show(code, "info");
        }
    }

    // ── KPIs ───────────────────────────────────────────────────────

    get aovDelta(): number | null {
        const s = this.stats;
        if (!s?.averageOrderValue || !s.averageOrderValueOthers) return null;
        return Math.round(((s.averageOrderValue - s.averageOrderValueOthers) / s.averageOrderValueOthers) * 100);
    }

    // ── Chart ──────────────────────────────────────────────────────

    private buildChart(stats: PromotionStats) {
        if (!stats.perDay.length) {
            this.chartData = null;
            return;
        }
        this.chartData = {
            labels: stats.perDay.map((d) => new Date(d.day + "T00:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" })),
            datasets: [
                { type: "bar", label: "Uses", data: stats.perDay.map((d) => d.uses), backgroundColor: "#6366f1", borderRadius: 4, maxBarThickness: 36, yAxisID: "y" },
                { type: "line", label: "Revenue", data: stats.perDay.map((d) => d.revenue), borderColor: "#22c55e", backgroundColor: "#22c55e", tension: 0.3, yAxisID: "y1" },
            ],
        };
    }

    private initChartOptions() {
        const grid = "rgba(0,0,0,0.05)";
        const tick = { color: "#64748b", font: { family: "'Inter',sans-serif", size: 11 } };
        this.chartOptions = {
            maintainAspectRatio: false,
            plugins: { legend: { labels: { ...tick, usePointStyle: true } } },
            scales: {
                x: { grid: { display: false }, ticks: tick },
                y: { beginAtZero: true, grid: { color: grid }, ticks: { ...tick, precision: 0 }, title: { display: true, text: "Uses", ...tick } },
                y1: { beginAtZero: true, position: "right", grid: { display: false }, ticks: { ...tick, callback: (v: number) => "$" + v } },
            },
        };
    }

    // ── Codes (personal promotions) ────────────────────────────────

    onCodesLazyLoad(event: TableLazyLoadEvent) {
        this.codesPerPage = event.rows ?? this.codesPerPage;
        this.codesPage = Math.floor((event.first ?? 0) / this.codesPerPage) + 1;
        this.loadCodes();
    }

    onCodeSearch() {
        this.codeSearch$.next();
    }

    // ── Excel (EXCEL-TEMPLATES-PLAN.md Phase 6) ─────────────────────────────────────────────────
    // The code table's filters of the last load (the search is debounced: the box may hold text not applied yet)
    private appliedCodeFilters: { search: string; status: string } = { search: "", status: "all" };
    readonly exportCodesRequest = () => this.promotionsService.exportCodes(this.id, this.appliedCodeFilters);
    readonly exportCodesConfirm = "This file contains customer email addresses. Store it securely and delete it when you no longer need it.";

    showCodesImport = false;
    lastIssuedSince: string | null = null; // after an import: "Download issued codes"
    lastIssuedCount = 0;
    downloadingIssued = false;

    openCodesImport() {
        this.lastIssuedSince = null;
        this.showCodesImport = true;
    }
    readonly codesTemplateRequest = () => this.promotionsService.codesTemplate(this.id);
    readonly uploadCodes = (file: File, dryRun: boolean) => this.promotionsService.importCodes(this.id, file, dryRun);
    readonly describeCodesImport = (result: ImportResult) => codesSummaryLines(result as ImportResult<CodesImportSummary>);

    onCodesImported(result: ImportResult) {
        const summary = (result as ImportResult<CodesImportSummary>).summary;
        this.lastIssuedSince = summary.toIssue ? summary.issuedSince : null;
        this.lastIssuedCount = summary.toIssue;
        this.toastService.show(summary.toIssue ? `${summary.toIssue} code${summary.toIssue === 1 ? "" : "s"} issued` : "No new codes: everyone already had one", "success");
        this.loadCodes();
        this.promotionsService.get(this.id).pipe(take(1)).subscribe({
            next: (p) => (this.promotion = p),
            error: () => this.toastService.show("Codes issued, but the promotion could not be refreshed", "warn"),
        });
    }

    downloadIssuedCodes() {
        if (!this.lastIssuedSince || this.downloadingIssued) return;
        this.downloadingIssued = true;
        this.promotionsService
            .exportCodes(this.id, { issuedSince: this.lastIssuedSince })
            .pipe(take(1))
            .subscribe({
                next: (res) => {
                    this.downloadingIssued = false;
                    saveResponse(res, "issued-codes.xlsx");
                },
                error: async (err) => {
                    this.downloadingIssued = false;
                    this.toastService.show(await blobErrorMessage(err, "The issued codes could not be downloaded."), "error");
                },
            });
    }

    loadCodes() {
        this.codesLoading = true;
        this.appliedCodeFilters = { search: this.codeSearch.trim(), status: this.codeStatus };
        this.promotionsService
            .codes(this.id, { search: this.codeSearch.trim(), status: this.codeStatus, pageNumber: this.codesPage, itemsPerPage: this.codesPerPage })
            .pipe(take(1))
            .subscribe({
                next: (res) => {
                    this.codes = res.data;
                    this.codesTotal = res.meta.totalItems;
                    this.codesLoading = false;
                },
                error: () => {
                    this.codesLoading = false;
                    this.toastService.show("Failed to load codes", "error");
                },
            });
    }

    openIssue() {
        this.selectedCustomers = [];
        this.issueResult = null;
        this.showIssue = true;
    }

    searchCustomers(event: AutoCompleteCompleteEvent) {
        this.usersService
            .getCustomers({ search: event.query, pageNumber: 0, itemsPerPage: 20 })
            .pipe(take(1))
            .subscribe({
                next: (res) => {
                    const chosen = new Set(this.selectedCustomers.map((c) => c.id));
                    this.customerSuggestions = res.data.filter((c) => !chosen.has(c.id));
                },
                error: () => (this.customerSuggestions = []),
            });
    }

    issue() {
        if (!this.selectedCustomers.length) return;
        this.issuing = true;
        this.promotionsService
            .issueCodes(
                this.id,
                this.selectedCustomers.map((c) => c.id),
            )
            .pipe(take(1))
            .subscribe({
                next: (res) => {
                    this.issuing = false;
                    this.issueResult = res;
                    this.selectedCustomers = [];
                    this.loadCodes();
                    this.promotionsService.get(this.id).pipe(take(1)).subscribe({
                        next: (p) => (this.promotion = p),
                        error: () => this.toastService.show("Codes issued, but the promotion could not be refreshed", "warn"),
                    });
                },
                error: (err) => {
                    this.issuing = false;
                    this.toastService.show(err?.error?.message ?? "Failed to issue codes", "error");
                },
            });
    }

    emailOf(userId: number): string {
        return this.issueResult?.issued.find((i) => i.userId === userId)?.email ?? `#${userId}`;
    }
}
