import { HttpClient, HttpErrorResponse, provideHttpClient, withInterceptors } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { fakeAsync, flushMicrotasks, TestBed, tick } from "@angular/core/testing";
import { MessageService } from "primeng/api";
import { environment } from "../../../environments/environment";
import { apiFailureInterceptor, READ_TIMEOUT_MS } from "../interceptors/api-failure.interceptor";
import { ToastService } from "../services/toast.service";
import { LONG_READ_TIMEOUT_MS, longRead, quietly } from "./failure";

const ID = "6f1c2a3b-1111-4222-8333-944445555666";
const URL = `${environment.apiUrl}/products`;

describe("apiFailureInterceptor and the failure toast", () => {
    let http: HttpClient;
    let backend: HttpTestingController;
    let toasts: string[];

    beforeEach(() => {
        TestBed.configureTestingModule({
            providers: [provideHttpClient(withInterceptors([apiFailureInterceptor])), provideHttpClientTesting(), MessageService],
        });
        http = TestBed.inject(HttpClient);
        backend = TestBed.inject(HttpTestingController);
        toasts = [];
        TestBed.inject(MessageService).messageObserver.subscribe((message) => toasts.push((message as { detail: string }).detail));
    });

    const fail = (status = 500, body: object | string = { message: "Internal server error" }) =>
        backend.expectOne(URL).flush(body, { status, statusText: "Error", headers: { "X-Request-Id": ID } });

    it("adds the reference to the component's own toast, as the only toast", fakeAsync(() => {
        const toast = TestBed.inject(ToastService);
        http.get(URL).subscribe({ error: () => toast.show("Failed to load products", "error") });
        fail();
        flushMicrotasks();
        expect(toasts).toEqual(["Failed to load products (Reference: 6f1c2a3b)"]);
    }));

    it("gives handlers that show the server's message a readable one, with the reference once", fakeAsync(() => {
        const toast = TestBed.inject(ToastService);
        http.get(URL).subscribe({ error: (err) => toast.show(err.error?.message ?? "fallback", "warn") });
        fail();
        flushMicrotasks();
        expect(toasts).toEqual(["Something went wrong on our side. Please try again. (Reference: 6f1c2a3b)"]);
    }));

    it("shows a toast when the component shows none", fakeAsync(() => {
        http.get(URL).subscribe({ error: () => undefined });
        fail();
        flushMicrotasks();
        expect(toasts).toEqual(["Something went wrong on our side. Please try again. (Reference: 6f1c2a3b)"]);
    }));

    it("shows none for optional requests", fakeAsync(() => {
        http.get(URL, { context: quietly() }).subscribe({ error: () => undefined });
        fail();
        flushMicrotasks();
        expect(toasts).toEqual([]);
    }));

    it("survives a proxy's HTML or empty body", fakeAsync(() => {
        let error!: HttpErrorResponse;
        http.get(URL).subscribe({ error: (err) => (error = err) });
        backend.expectOne(URL).flush("", { status: 503, statusText: "Unavailable" });
        flushMicrotasks();
        expect(error.error.message).toBe("Something went wrong on our side. Please try again.");
    }));

    it("explains an unreachable API", fakeAsync(() => {
        let error!: HttpErrorResponse;
        http.get(URL).subscribe({ error: (err) => (error = err) });
        backend.expectOne(URL).error(new ProgressEvent("error"));
        flushMicrotasks();
        expect(error.status).toBe(0);
        expect(error.error.message).toContain("can't reach the server");
    }));

    it("leaves a 4xx to the component", fakeAsync(() => {
        let error!: HttpErrorResponse;
        http.get(URL).subscribe({ error: (err) => (error = err) });
        fail(409, { message: "Your order total has changed.", code: "TOTAL_CHANGED" });
        flushMicrotasks();
        expect(error.error).toEqual({ message: "Your order total has changed.", code: "TOTAL_CHANGED" });
        expect(toasts).toEqual([]);
    }));

    it("does not put the reference on a later, unrelated toast", fakeAsync(() => {
        http.get(URL, { context: quietly() }).subscribe({ error: () => undefined });
        fail();
        flushMicrotasks();
        TestBed.inject(ToastService).show("Saved", "success");
        expect(toasts).toEqual(["Saved"]);
    }));

    it("ends a read that hangs", fakeAsync(() => {
        let error: HttpErrorResponse | undefined;
        http.get(URL).subscribe({ error: (err) => (error = err) });
        backend.expectOne(URL);
        tick(READ_TIMEOUT_MS + 1);
        flushMicrotasks();
        expect(error?.status).toBe(0);
    }));

    it("waits longer for long reads (Excel exports)", fakeAsync(() => {
        let error: HttpErrorResponse | undefined;
        let done = false;
        http.get(URL, { context: longRead() }).subscribe({ next: () => (done = true), error: (err) => (error = err) });
        const request = backend.expectOne(URL);
        tick(READ_TIMEOUT_MS + 1);
        expect(error).toBeUndefined();
        request.flush({});
        expect(done).toBeTrue();

        http.get(URL, { context: longRead() }).subscribe({ error: (err) => (error = err) });
        backend.expectOne(URL);
        tick(LONG_READ_TIMEOUT_MS + 1);
        flushMicrotasks();
        expect(error?.status).toBe(0);
    }));

    it("never gives up on a write: it may still succeed on the server", fakeAsync(() => {
        let settled = false;
        http.post(URL, {}).subscribe({ next: () => (settled = true), error: () => (settled = true) });
        const request = backend.expectOne(URL);
        tick(READ_TIMEOUT_MS * 3);
        expect(settled).toBeFalse();
        request.flush({});
        expect(settled).toBeTrue();
    }));

    it("ignores other services", fakeAsync(() => {
        let error!: HttpErrorResponse;
        http.get("https://other.example/states").subscribe({ error: (err) => (error = err) });
        backend.expectOne("https://other.example/states").flush("down", { status: 500, statusText: "Error" });
        flushMicrotasks();
        expect(error.error).toBe("down");
        expect(toasts).toEqual([]);
    }));
});
