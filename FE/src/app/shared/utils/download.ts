import { HttpErrorResponse, HttpResponse } from "@angular/common/http";

// Excel downloads (EXCEL-TEMPLATES-PLAN.md, Phase 0.5). The request is made with
//   http.get(url, { responseType: "blob", observe: "response", context: longRead() })
// and the response handed to saveResponse().

// The filename from `Content-Disposition: attachment; filename="orders_2026-12-29.xlsx"`
// (the backend exposes that header through CORS).
export function filenameFrom(contentDisposition: string | null, fallback: string): string {
    const match = contentDisposition?.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i);
    if (!match) return fallback;
    try {
        return decodeURIComponent(match[1]).replace(/[\\/]/g, "_");
    } catch {
        return match[1];
    }
}

// Saves a downloaded file with the server's filename.
export function saveResponse(res: HttpResponse<Blob>, fallbackName: string): void {
    if (!res.body) return;
    saveBlob(res.body, filenameFrom(res.headers.get("Content-Disposition"), fallbackName));
}

export function saveBlob(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.style.display = "none";
    document.body.appendChild(link);
    link.click();
    link.remove();
    // Some browsers read the URL after click() returns
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// With responseType "blob", an error's JSON body ({ message }) also arrives as a Blob. This reads it.
// Failures (5xx / no connection) already carry a readable message from apiFailureInterceptor.
export async function blobErrorMessage(error: unknown, fallback: string): Promise<string> {
    if (!(error instanceof HttpErrorResponse)) return fallback;
    const body: unknown = error.error;
    if (body instanceof Blob) {
        try {
            const parsed = JSON.parse(await body.text()) as { message?: unknown };
            return typeof parsed.message === "string" && parsed.message ? parsed.message : fallback;
        } catch {
            return fallback;
        }
    }
    const message = (body as { message?: unknown } | null)?.message;
    return typeof message === "string" && message ? message : fallback;
}
