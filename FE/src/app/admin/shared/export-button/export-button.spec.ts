import { HttpErrorResponse, HttpHeaders, HttpResponse } from "@angular/common/http";
import { TestBed } from "@angular/core/testing";
import { MessageService } from "primeng/api";
import { provideNoopAnimations } from "@angular/platform-browser/animations";
import { of, throwError } from "rxjs";
import { ExportButtonComponent } from "./export-button.component";

describe("ExportButtonComponent", () => {
    let button: ExportButtonComponent;
    let requests: number;
    let toasts: string[];
    const file = new HttpResponse({ body: new Blob(["x"]), headers: new HttpHeaders({ "Content-Disposition": 'attachment; filename="customers.xlsx"' }) });

    beforeEach(() => {
        TestBed.configureTestingModule({ imports: [ExportButtonComponent], providers: [MessageService, provideNoopAnimations()] });
        button = TestBed.createComponent(ExportButtonComponent).componentInstance;
        requests = 0;
        button.request = () => {
            requests++;
            return of(file);
        };
        toasts = [];
        TestBed.inject(MessageService).messageObserver.subscribe((m) => toasts.push((m as { detail: string }).detail));
        spyOn(HTMLAnchorElement.prototype, "click"); // no real download in the test browser
    });

    it("downloads on click", () => {
        button.download();
        expect(requests).toBe(1);
        expect(HTMLAnchorElement.prototype.click).toHaveBeenCalled();
        expect(button.loading).toBeFalse();
    });

    it("asks first in a dialog when there is a confirmation; Cancel downloads nothing", () => {
        button.confirmMessage = "Contains e-mails.";
        button.download();
        expect(button.showConfirm).toBeTrue();
        expect(requests).toBe(0);
        button.cancelConfirm();
        expect(button.showConfirm).toBeFalse();
        expect(requests).toBe(0);

        button.download();
        button.confirmDownload();
        expect(button.showConfirm).toBeFalse();
        expect(requests).toBe(1);
    });

    it("the dialog shows the header and message (PrimeNG, not the browser's confirm)", async () => {
        const fixture = TestBed.createComponent(ExportButtonComponent);
        const component = fixture.componentInstance;
        component.request = button.request;
        component.confirmHeader = "Download customer data?";
        component.confirmMessage = "Contains e-mails.";
        const browserConfirm = spyOn(window, "confirm");
        fixture.detectChanges();
        (fixture.nativeElement.querySelector("[data-test=export-button] button") as HTMLButtonElement).click();
        fixture.detectChanges();
        await fixture.whenStable();
        const dialog = document.body.querySelector(".p-dialog") as HTMLElement;
        expect(dialog?.textContent).toContain("Download customer data?");
        expect(dialog?.textContent).toContain("Contains e-mails.");
        expect(browserConfirm).not.toHaveBeenCalled();
        expect(requests).toBe(0);
        (dialog.querySelector("[data-test=export-confirm-ok] button") as HTMLButtonElement).click();
        expect(requests).toBe(1);
        fixture.destroy();
    });

    it("shows the server's message when the export is refused", async () => {
        const blob = new Blob([JSON.stringify({ message: "Too many customers to export (60000)." })]);
        button.request = () => throwError(() => new HttpErrorResponse({ status: 400, error: blob }));
        button.download();
        // The Blob is read asynchronously: wait for the toast (at most 1 s)
        for (let i = 0; i < 100 && !toasts.length; i++) await new Promise((resolve) => setTimeout(resolve, 10));
        expect(toasts).toEqual(["Too many customers to export (60000)."]);
        expect(button.loading).toBeFalse();
    });
});
