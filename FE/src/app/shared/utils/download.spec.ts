import { HttpErrorResponse, HttpHeaders, HttpResponse } from "@angular/common/http";
import { blobErrorMessage, filenameFrom, saveResponse } from "./download";

describe("download helpers", () => {
    it("filenameFrom reads the filename of Content-Disposition", () => {
        expect(filenameFrom('attachment; filename="orders_2026-12-29.xlsx"', "x.xlsx")).toBe("orders_2026-12-29.xlsx");
        expect(filenameFrom("attachment; filename=plain.xlsx", "x.xlsx")).toBe("plain.xlsx");
        expect(filenameFrom("attachment; filename*=UTF-8''caf%C3%A9.xlsx", "x.xlsx")).toBe("café.xlsx");
        expect(filenameFrom('attachment; filename="../../evil.xlsx"', "x.xlsx")).toBe(".._.._evil.xlsx");
        expect(filenameFrom(null, "x.xlsx")).toBe("x.xlsx");
        expect(filenameFrom("attachment", "x.xlsx")).toBe("x.xlsx");
    });

    it("blobErrorMessage reads the server's message from a Blob body", async () => {
        const blob = new Blob([JSON.stringify({ message: "Too many orders to export (60000)." })], { type: "application/json" });
        expect(await blobErrorMessage(new HttpErrorResponse({ status: 400, error: blob }), "fallback")).toBe("Too many orders to export (60000).");
        expect(await blobErrorMessage(new HttpErrorResponse({ status: 400, error: new Blob(["<html>"]) }), "fallback")).toBe("fallback");
        // Failures arrive with a plain object from apiFailureInterceptor
        expect(await blobErrorMessage(new HttpErrorResponse({ status: 500, error: { message: "Something went wrong" } }), "fallback")).toBe("Something went wrong");
        expect(await blobErrorMessage(new Error("x"), "fallback")).toBe("fallback");
    });

    it("saveResponse clicks a download link with the server's filename", () => {
        let clicked: HTMLAnchorElement | null = null;
        spyOn(HTMLAnchorElement.prototype, "click").and.callFake(function (this: HTMLAnchorElement) {
            clicked = this;
        });
        const res = new HttpResponse({ body: new Blob(["x"]), headers: new HttpHeaders({ "Content-Disposition": 'attachment; filename="orders.xlsx"' }) });
        saveResponse(res, "fallback.xlsx");
        expect(clicked!.download).toBe("orders.xlsx");
        expect(clicked!.href).toMatch(/^blob:/);
        expect(document.body.contains(clicked!)).toBeFalse(); // removed again
    });
});
