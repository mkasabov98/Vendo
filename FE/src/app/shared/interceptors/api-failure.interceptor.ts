import { HttpErrorResponse, HttpHeaders, HttpInterceptorFn } from "@angular/common/http";
import { inject } from "@angular/core";
import { catchError, throwError, timeout, TimeoutError } from "rxjs";
import { environment } from "../../../environments/environment";
import { FailureNoticeService } from "../errors/failure-notice.service";
import { describeFailure, isFailure, isLongRead, isQuiet, LONG_READ_TIMEOUT_MS, referenceOf } from "../errors/failure";
import { report } from "../monitoring/monitoring";

// A request that hangs would keep its spinner forever. Reads only: a write may still succeed on the
// server after we stopped waiting (e.g. checkout), so those keep waiting.
// `each`, not `first`: HttpClient emits a "Sent" event at once, which would end a `first` timeout.
export const READ_TIMEOUT_MS = 30_000;

// A navigation or reload aborts running requests, which is not a failure.
let leaving = false;
addEventListener("pagehide", () => (leaving = true));
addEventListener("pageshow", () => (leaving = false));

export const apiFailureInterceptor: HttpInterceptorFn = (req, next) => {
    if (!req.url.startsWith(environment.apiUrl)) return next(req); // other services (countries, cities)
    const notice = inject(FailureNoticeService);

    const limit = isLongRead(req.context) ? LONG_READ_TIMEOUT_MS : READ_TIMEOUT_MS; // longRead(): Excel exports
    const response$ = req.method === "GET" ? next(req).pipe(timeout({ each: limit })) : next(req);
    return response$.pipe(
        catchError((thrown: unknown) => {
            const timedOut = thrown instanceof TimeoutError;
            if (!timedOut && !(thrown instanceof HttpErrorResponse)) return throwError(() => thrown);

            const status = timedOut ? 0 : thrown.status;
            if (!isFailure(status)) return throwError(() => thrown); // 4xx: the component's to explain

            const headers = timedOut ? new HttpHeaders() : thrown.headers;
            const header = headers.get("X-Request-Id") ?? (timedOut ? undefined : thrown.error?.requestId);
            const requestId = typeof header === "string" && /^[\w-]{8,64}$/.test(header) ? header : undefined;
            const reference = referenceOf(requestId);

            if (!leaving) {
                notice.failed(status, reference, isQuiet(req.context));
                // Not when the visitor is simply offline.
                if (status !== 0 || navigator.onLine) reportFailure(req.method, req.url, status, timedOut, requestId);
            }

            return throwError(
                () =>
                    new HttpErrorResponse({
                        error: { message: describeFailure(status, reference), requestId },
                        headers,
                        status,
                        statusText: timedOut ? "Timeout" : thrown.statusText,
                        url: req.url,
                    }),
            );
        }),
    );
};

function reportFailure(method: string, url: string, status: number, timedOut: boolean, requestId?: string) {
    // The pattern, not the values: /app/products/12 becomes /app/products/:id
    const route = new URL(url, location.origin).pathname
        .split("/")
        .map((part) => (/^[A-Za-z-]*$/.test(part) ? part : ":id"))
        .join("/");
    const tags: Record<string, string> = { event: "http.failed", method, route, status: String(status) };
    if (requestId) tags["requestId"] = requestId;

    const what = timedOut ? "API did not answer in time" : status === 0 ? "API unreachable" : `HTTP ${status} ${method} ${route}`;
    // An unreachable API is one problem, whichever of the page's requests noticed it.
    const problem = timedOut ? ["timeout", route] : status === 0 ? ["unreachable"] : [String(status), method, route];
    report(new Error(what), tags, ["http.failed", ...problem]);
}
