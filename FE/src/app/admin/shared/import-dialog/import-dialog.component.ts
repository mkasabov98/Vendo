import { HttpErrorResponse, HttpResponse } from "@angular/common/http";
import { Component, ElementRef, EventEmitter, Input, OnChanges, Output, SimpleChanges, ViewChild } from "@angular/core";
import { Observable, Subscription, take } from "rxjs";
import { ButtonModule } from "primeng/button";
import { DialogModule } from "primeng/dialog";
import { TableModule } from "primeng/table";
import { TagModule } from "primeng/tag";
import { ImportDetails, ImportResult, isError, RowProblem } from "../../models/import.models";
import { blobErrorMessage, saveBlob, saveResponse } from "../../../shared/utils/download";
import { ToastService } from "../../../shared/services/toast.service";

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // the backend's limit (upload.middleware.ts)

// Builds the "error report" CSV in the browser. Cells starting with = + - @ are prefixed with ' so a
// spreadsheet opening the CSV does not run them as formulas (messages can quote cell contents).
export function problemsCsv(problems: RowProblem[]): string {
    const cell = (value: string | number | null) => {
        let text = value === null ? "" : String(value);
        if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
        return `"${text.replace(/"/g, '""')}"`;
    };
    const rows = problems.map((p) => [p.severity ?? "error", p.sheet, p.row, p.column, p.message].map(cell).join(","));
    return ["Severity,Sheet,Row,Column,Message", ...rows].join("\r\n");
}

type Step = "choose" | "checking" | "checked" | "importing" | "done";

// The import dialog of the admin pages (EXCEL-TEMPLATES-PLAN.md, Phase 0.5):
//   1. download the template (optional)  2. choose a file  3. Check (dry run: nothing is changed)
//   4. Import (only when the check found no errors; the same file is sent again and checked again)
//
//   <app-import-dialog [(visible)]="showImport" title="Import stock" [upload]="uploadStock"
//       [templateRequest]="stockTemplate" [describe]="describeStock" [optionsKey]="force" (imported)="reload()">
//       <!-- optional extra options (checkboxes); change optionsKey when they change -->
//       <div templateOptions>optional: shown above the template button (e.g. a category for the template)</div>
//   </app-import-dialog>
@Component({
    selector: "app-import-dialog",
    standalone: true,
    imports: [ButtonModule, DialogModule, TableModule, TagModule],
    templateUrl: "./import-dialog.component.html",
    styleUrl: "./import-dialog.component.scss",
})
export class ImportDialogComponent implements OnChanges {
    @Input() visible = false;
    @Output() visibleChange = new EventEmitter<boolean>();
    @Input({ required: true }) title = "";
    @Input() intro = "";
    @Input() templateRequest?: () => Observable<HttpResponse<Blob>>;
    @Input() templateName = "template.xlsx";
    @Input() templateLabel = "Download template";
    @Input({ required: true }) upload!: (file: File, dryRun: boolean) => Observable<ImportResult>;
    // Summary lines for a result, e.g. ["37 variants will change", "2 products become inactive"]
    @Input() describe: (result: ImportResult) => string[] = () => [];
    // A table under the summary (e.g. every change); null = none
    @Input() details: (result: ImportResult) => ImportDetails | null = () => null;
    // Page-specific options (projected content) that change what the import does: a new value clears the check.
    @Input() optionsKey: unknown = null;
    @Output() imported = new EventEmitter<ImportResult>();

    @ViewChild("fileInput") fileInput?: ElementRef<HTMLInputElement>;

    step: Step = "choose";
    file: File | null = null;
    fileError = "";
    result: ImportResult | null = null;
    requestError = "";
    templateLoading = false;
    private running?: Subscription;

    constructor(private toastService: ToastService) {}

    ngOnChanges(changes: SimpleChanges) {
        if (changes["optionsKey"] && !changes["optionsKey"].firstChange) this.clearCheck();
        if (changes["visible"]?.currentValue === true && !changes["visible"].previousValue) this.resetAll();
    }

    get errors(): RowProblem[] {
        return this.result?.problems.filter(isError) ?? [];
    }
    get warnings(): RowProblem[] {
        return this.result?.problems.filter((p) => !isError(p)) ?? [];
    }
    get summaryLines(): string[] {
        return this.result ? this.describe(this.result) : [];
    }
    // Built once per result: a new object on every change detection would re-render the table (and reset its page)
    private detailsFor: ImportResult | null = null;
    private detailsCache: ImportDetails | null = null;
    get detailTable(): ImportDetails | null {
        if (this.result !== this.detailsFor) {
            this.detailsFor = this.result;
            this.detailsCache = this.result ? this.details(this.result) : null;
        }
        return this.detailsCache;
    }
    get busy(): boolean {
        return this.step === "checking" || this.step === "importing";
    }
    get canImport(): boolean {
        return this.step === "checked" && !!this.result?.ok && !!this.file;
    }

    downloadTemplate() {
        if (!this.templateRequest || this.templateLoading) return;
        this.templateLoading = true;
        this.templateRequest()
            .pipe(take(1))
            .subscribe({
                next: (res) => {
                    this.templateLoading = false;
                    saveResponse(res, this.templateName);
                },
                error: async (err) => {
                    this.templateLoading = false;
                    this.toastService.show(await blobErrorMessage(err, "The template could not be downloaded."), "error");
                },
            });
    }

    chooseFile() {
        this.fileInput?.nativeElement.click();
    }

    onFileSelected(event: Event) {
        const input = event.target as HTMLInputElement;
        const file = input.files?.[0] ?? null;
        input.value = ""; // choosing the same file again (after fixing it in Excel) fires change again
        if (!file) return;
        this.clearCheck();
        this.fileError = "";
        if (!/\.xlsx$/i.test(file.name)) {
            this.file = null;
            this.fileError = "Choose an Excel file (.xlsx). Save other formats from Excel as 'Excel Workbook (.xlsx)'.";
            return;
        }
        if (file.size > MAX_UPLOAD_BYTES) {
            this.file = null;
            this.fileError = "The file is larger than 5 MB.";
            return;
        }
        this.file = file;
    }

    check() {
        this.send(true);
    }

    runImport() {
        if (this.canImport) this.send(false);
    }

    private send(dryRun: boolean) {
        if (!this.file || this.busy) return;
        this.step = dryRun ? "checking" : "importing";
        this.requestError = "";
        this.running = this.upload(this.file, dryRun)
            .pipe(take(1))
            .subscribe({
                next: (result) => this.finish(result, dryRun),
                error: (err: unknown) => {
                    // 422: the import found problems and wrote nothing; the body is a normal result
                    if (err instanceof HttpErrorResponse && err.status === 422 && err.error?.problems) return this.finish(err.error as ImportResult, dryRun);
                    this.step = dryRun ? "choose" : "checked";
                    const message = err instanceof HttpErrorResponse && typeof err.error?.message === "string" ? err.error.message : "";
                    this.requestError = message || (dryRun ? "The file could not be checked. Please try again." : "The import failed. Please try again.");
                },
            });
    }

    private finish(result: ImportResult, dryRun: boolean) {
        this.result = result;
        if (!dryRun && result.ok) {
            this.step = "done";
            this.imported.emit(result);
        } else {
            this.step = "checked"; // a failed import shows its problems like a check does
        }
    }

    downloadProblems() {
        if (!this.result) return;
        const csv = problemsCsv(this.result.problems);
        saveBlob(new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" }), "import-problems.csv"); // BOM: Excel reads UTF-8
    }

    close() {
        if (this.step === "importing") return; // the import is being written; closing would hide its outcome
        this.running?.unsubscribe();
        this.visible = false;
        this.visibleChange.emit(false);
    }

    private clearCheck() {
        if (this.step === "importing") return; // never cancel an import that is being written
        this.running?.unsubscribe();
        this.result = null;
        this.requestError = "";
        this.step = "choose";
    }

    private resetAll() {
        this.clearCheck();
        this.step = "choose";
        this.file = null;
        this.fileError = "";
    }
}
