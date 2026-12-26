import { Component, OnInit, ViewChild } from "@angular/core";
import { DatePipe } from "@angular/common";
import { RouterLink } from "@angular/router";
import { take } from "rxjs";
import { ButtonModule } from "primeng/button";
import { TagModule } from "primeng/tag";
import { TooltipModule } from "primeng/tooltip";
import { DialogModule } from "primeng/dialog";
import { ToggleSwitchModule } from "primeng/toggleswitch";
import { SkeletonModule } from "primeng/skeleton";
import { FormsModule } from "@angular/forms";
import { AdminBanner, BANNER_STATUS_LABEL, BANNER_STATUS_SEVERITY } from "../models/admin-banners.models";
import { AdminBannersService } from "../services/admin-banners.service";
import { ToastService } from "../../shared/services/toast.service";
import { BannerFormComponent } from "./banner-form/banner-form.component";
import { PromoBannerComponent } from "../../storefront/promo-banner/promo-banner.component";
import { bannerBackground } from "../../shared/constants/banner-backgrounds";

// Admin → Banners: every banner with its storefront look (slim preview), status and schedule.
// Only one banner is shown at a time: the live one (latest start wins when several could show).
@Component({
    selector: "app-admin-banners",
    standalone: true,
    imports: [DatePipe, RouterLink, FormsModule, ButtonModule, TagModule, TooltipModule, DialogModule, ToggleSwitchModule, SkeletonModule, BannerFormComponent, PromoBannerComponent],
    templateUrl: "./banners.component.html",
    styleUrl: "./banners.component.scss",
})
export class AdminBannersComponent implements OnInit {
    @ViewChild(BannerFormComponent) form?: BannerFormComponent;

    banners: AdminBanner[] = [];
    loading = true;
    toDelete: AdminBanner | null = null;
    deleting = false;

    readonly statusLabel = BANNER_STATUS_LABEL;
    readonly statusSeverity = BANNER_STATUS_SEVERITY;
    readonly bgLabel = (key: string) => bannerBackground(key).label;

    constructor(
        private bannersService: AdminBannersService,
        private toastService: ToastService,
    ) {}

    ngOnInit(): void {
        this.load();
    }

    get live(): AdminBanner | undefined {
        return this.banners.find((b) => b.status === "live");
    }

    load() {
        this.loading = true;
        this.bannersService
            .list()
            .pipe(take(1))
            .subscribe({
                next: (b) => {
                    this.banners = b;
                    this.loading = false;
                },
                error: () => {
                    this.loading = false;
                    this.toastService.show("Failed to load banners", "error");
                },
            });
    }

    openCreate() {
        this.form?.open();
    }

    openEdit(b: AdminBanner) {
        this.form?.open(b);
    }

    toggleEnabled(b: AdminBanner, enabled: boolean) {
        this.bannersService
            .update(b.id, { isEnabled: enabled })
            .pipe(take(1))
            .subscribe({
                next: (res) => {
                    this.toastService.show(`"${res.name}" ${enabled ? "enabled" : "disabled"}`, "success");
                    this.load();
                },
                error: (err) => {
                    this.toastService.show(err?.error?.message ?? "Failed to update the banner", "error");
                    this.load();
                },
            });
    }

    confirmDelete() {
        const b = this.toDelete;
        if (!b) return;
        this.deleting = true;
        this.bannersService
            .delete(b.id)
            .pipe(take(1))
            .subscribe({
                next: () => {
                    this.deleting = false;
                    this.toDelete = null;
                    this.toastService.show(`"${b.name}" deleted`, "success");
                    this.load();
                },
                error: (err) => {
                    this.deleting = false;
                    this.toastService.show(err?.error?.message ?? "Failed to delete the banner", "error");
                },
            });
    }

    overlapNames(b: AdminBanner): string {
        return b.overlapsWith.map((o) => o.name).join(", ");
    }

    statusText(b: AdminBanner): string {
        return BANNER_STATUS_LABEL[b.status];
    }

    statusSev(b: AdminBanner) {
        return BANNER_STATUS_SEVERITY[b.status];
    }
}
