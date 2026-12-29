import { HttpErrorResponse } from "@angular/common/http";
import { ComponentFixture, TestBed } from "@angular/core/testing";
import { provideNoopAnimations } from "@angular/platform-browser/animations";
import { MessageService } from "primeng/api";
import { of, Subject, throwError } from "rxjs";
import { ImportResult } from "../../models/import.models";
import { ImportDialogComponent, MAX_UPLOAD_BYTES, problemsCsv } from "./import-dialog.component";

describe("problemsCsv", () => {
    it("quotes cells and defuses formulas", () => {
        const csv = problemsCsv([
            { sheet: "Stock", row: 4, column: "New stock", message: 'must be a number, got "=1+1"' },
            { sheet: "Stock", row: 9, column: null, message: "=HYPERLINK(\"x\")", severity: "warning" },
        ]);
        expect(csv.split("\r\n")).toEqual([
            "Severity,Sheet,Row,Column,Message",
            '"error","Stock","4","New stock","must be a number, got ""=1+1"""',
            '"warning","Stock","9","","\'=HYPERLINK(""x"")"',
        ]);
    });
});

describe("ImportDialogComponent", () => {
    let fixture: ComponentFixture<ImportDialogComponent>;
    let dialog: ImportDialogComponent;
    let calls: { file: File; dryRun: boolean }[];
    let answer: (dryRun: boolean) => ReturnType<ImportDialogComponent["upload"]>;

    const ok: ImportResult = { dryRun: true, ok: true, summary: { rows: 3 }, problems: [] };
    const bad: ImportResult = { dryRun: true, ok: false, summary: {}, problems: [{ sheet: "Stock", row: 2, column: "New stock", message: "must be a number" }] };
    const xlsx = (name = "stock.xlsx", size = 10) => new File([new Uint8Array(size)], name);
    const select = (file: File) => dialog.onFileSelected({ target: { files: [file], value: "" } } as unknown as Event);

    beforeEach(() => {
        TestBed.configureTestingModule({ imports: [ImportDialogComponent], providers: [MessageService, provideNoopAnimations()] });
        fixture = TestBed.createComponent(ImportDialogComponent);
        dialog = fixture.componentInstance;
        calls = [];
        answer = () => of(ok);
        dialog.title = "Import";
        dialog.upload = (file, dryRun) => {
            calls.push({ file, dryRun });
            return answer(dryRun);
        };
    });

    it("refuses other files and files over 5 MB before uploading", () => {
        select(xlsx("stock.csv"));
        expect(dialog.file).toBeNull();
        expect(dialog.fileError).toContain(".xlsx");
        select(xlsx("big.xlsx", MAX_UPLOAD_BYTES + 1));
        expect(dialog.fileError).toContain("5 MB");
        expect(calls).toEqual([]);
    });

    it("checks first (dry run), then imports the same file", () => {
        const imported: ImportResult[] = [];
        dialog.imported.subscribe((r) => imported.push(r));
        const file = xlsx();
        select(file);
        expect(dialog.canImport).toBeFalse();
        dialog.check();
        expect(calls).toEqual([{ file, dryRun: true }]);
        expect(dialog.canImport).toBeTrue();
        answer = () => of({ ...ok, dryRun: false });
        dialog.runImport();
        expect(calls[1]).toEqual({ file, dryRun: false });
        expect(dialog.step).toBe("done");
        expect(imported.length).toBe(1);
    });

    it("cannot import after a check with problems; a 422 import shows its problems", () => {
        select(xlsx());
        answer = () => of(bad);
        dialog.check();
        expect(dialog.errors.length).toBe(1);
        expect(dialog.canImport).toBeFalse();

        answer = (dryRun) => (dryRun ? of(ok) : throwError(() => new HttpErrorResponse({ status: 422, error: { ...bad, dryRun: false } })));
        dialog.check();
        dialog.runImport();
        expect(dialog.step).toBe("checked");
        expect(dialog.errors.length).toBe(1);
    });

    it("a new file or changed options clear the check", () => {
        select(xlsx());
        dialog.check();
        expect(dialog.result).not.toBeNull();
        dialog.optionsKey = true;
        dialog.ngOnChanges({ optionsKey: { currentValue: true, previousValue: null, firstChange: false, isFirstChange: () => false } });
        expect(dialog.result).toBeNull();
        dialog.check();
        select(xlsx("other.xlsx"));
        expect(dialog.result).toBeNull();
    });

    it("shows the server's message when the check fails, and cannot be closed while importing", () => {
        select(xlsx());
        answer = () => throwError(() => new HttpErrorResponse({ status: 400, error: { message: "This is not a Vendo stock file" } }));
        dialog.check();
        expect(dialog.requestError).toBe("This is not a Vendo stock file");
        expect(dialog.step).toBe("choose");

        const pending = new Subject<ImportResult>();
        answer = (dryRun) => (dryRun ? of(ok) : pending);
        dialog.check();
        dialog.visible = true;
        dialog.runImport();
        dialog.close();
        expect(dialog.visible).toBeTrue();
        pending.next({ ...ok, dryRun: false });
        expect(dialog.step).toBe("done");
    });
});
