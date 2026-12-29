import { HttpResponse } from "@angular/common/http";
import { Component, Input } from "@angular/core";
import { Observable, take } from "rxjs";
import { ButtonModule } from "primeng/button";
import { DialogModule } from "primeng/dialog";
import { TooltipModule } from "primeng/tooltip";
import { ToastService } from "../../../shared/services/toast.service";
import { blobErrorMessage, saveResponse } from "../../../shared/utils/download";

// "Export" button of the admin lists (EXCEL-TEMPLATES-PLAN.md, Phase 0.5): downloads the .xlsx the
// `request` returns, with a spinner meanwhile and a toast when it fails.
//   <app-export-button [request]="exportRequest" fallbackName="orders.xlsx" />
// `request` is called on click, so it picks up the filters of that moment.
// With `confirmMessage`, a dialog asks first (e.g. files with personal data).
@Component({
    selector: "app-export-button",
    standalone: true,
    imports: [ButtonModule, DialogModule, TooltipModule],
    template: `
        <p-button
            [label]="label"
            icon="pi pi-file-excel"
            severity="secondary"
            [outlined]="true"
            size="small"
            [loading]="loading"
            [disabled]="disabled"
            [pTooltip]="tooltip"
            tooltipPosition="bottom"
            (onClick)="download()"
            data-test="export-button"
        />

        <p-dialog [(visible)]="showConfirm" [modal]="true" [closable]="false" [header]="confirmHeader" [style]="{ width: '420px' }" data-test="export-confirm">
            <p class="confirm-text">{{ confirmMessage }}</p>
            <ng-template #footer>
                <p-button label="Cancel" severity="secondary" [text]="true" (onClick)="cancelConfirm()" data-test="export-confirm-cancel" />
                <p-button label="Download" icon="pi pi-download" (onClick)="confirmDownload()" data-test="export-confirm-ok" />
            </ng-template>
        </p-dialog>
    `,
    styles: `
        .confirm-text {
            margin: 0;
            line-height: 1.6;
            color: var(--p-surface-700);
            font-size: 0.9rem;
        }
    `,
})
export class ExportButtonComponent {
    @Input({ required: true }) request!: () => Observable<HttpResponse<Blob>>;
    @Input() fallbackName = "export.xlsx";
    @Input() label = "Export";
    @Input() tooltip = "Download as Excel (.xlsx) with the current filters";
    @Input() disabled = false;
    // Asked in a dialog before downloading, e.g. for files with personal data. Cancel = no download.
    @Input() confirmMessage = "";
    @Input() confirmHeader = "Download file?";

    loading = false;
    showConfirm = false;

    constructor(private toastService: ToastService) {}

    download() {
        if (this.loading) return;
        if (this.confirmMessage) {
            this.showConfirm = true;
            return;
        }
        this.start();
    }

    confirmDownload() {
        this.showConfirm = false;
        this.start();
    }

    cancelConfirm() {
        this.showConfirm = false;
    }

    private start() {
        this.loading = true;
        this.request()
            .pipe(take(1))
            .subscribe({
                next: (res) => {
                    this.loading = false;
                    saveResponse(res, this.fallbackName);
                },
                error: async (err) => {
                    this.loading = false;
                    this.toastService.show(await blobErrorMessage(err, "The export failed. Please try again."), "error");
                },
            });
    }
}
