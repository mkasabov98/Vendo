import { HttpClient, provideHttpClient, withInterceptors } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import { MessageService } from "primeng/api";
import { environment } from "../../../environments/environment";
import { authInterceptor } from "./auth.interceptor";

describe("authInterceptor", () => {
    let http: HttpClient;
    let backend: HttpTestingController;
    // A token that expires in an hour (only the payload is read here)
    const token = `x.${btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 }))}.y`;

    beforeEach(() => {
        TestBed.configureTestingModule({
            providers: [provideHttpClient(withInterceptors([authInterceptor])), provideHttpClientTesting(), provideRouter([]), MessageService],
        });
        http = TestBed.inject(HttpClient);
        backend = TestBed.inject(HttpTestingController);
        localStorage.setItem("jwt", JSON.stringify(token));
    });
    afterEach(() => {
        localStorage.removeItem("jwt");
        backend.verify();
    });

    it("sends JSON requests as JSON, with the token", () => {
        http.post(`${environment.apiUrl}/admin/products/create`, { name: "Mug" }).subscribe();
        const req = backend.expectOne(`${environment.apiUrl}/admin/products/create`);
        expect(req.request.headers.get("Content-Type")).toBe("application/json");
        expect(req.request.headers.get("Authorization")).toBe(`Bearer ${token}`);
        req.flush({});
    });

    it("leaves the content type of file uploads to the browser (multipart with its boundary)", () => {
        const form = new FormData();
        form.append("file", new Blob(["x"]), "stock.xlsx");
        http.post(`${environment.apiUrl}/admin/products/stock/import`, form).subscribe();
        const req = backend.expectOne(`${environment.apiUrl}/admin/products/stock/import`);
        expect(req.request.headers.has("Content-Type")).toBeFalse();
        expect(req.request.headers.get("Authorization")).toBe(`Bearer ${token}`);
        req.flush({});
    });
});
