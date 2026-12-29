import { HttpContext, HttpContextToken, HttpErrorResponse } from "@angular/common/http";

// A "failure" is an API error that is not the user's doing: a 5xx, or no answer at all (status 0).
// apiFailureInterceptor gives every failure a readable error.message, so the components' own
// `err?.error?.message ?? "..."` shows that, reference included.

export const isFailure = (status: number) => status === 0 || status >= 500;

// For optional extras (banner, live previews): still reported, but no toast when they fail.
const QUIET = new HttpContextToken<boolean>(() => false);
export const quietly = () => new HttpContext().set(QUIET, true);
export const isQuiet = (context: HttpContext) => context.get(QUIET);

// For reads that may take long on the server (Excel exports): wait up to 2 minutes instead of 30 s.
export const LONG_READ_TIMEOUT_MS = 120_000;
const LONG_READ = new HttpContextToken<boolean>(() => false);
export const longRead = (context = new HttpContext()) => context.set(LONG_READ, true);
export const isLongRead = (context: HttpContext) => context.get(LONG_READ);

// The first 8 characters are enough to find the request in the logs and in Sentry (requestId:6f1c2a3b*).
export const referenceOf = (requestId: string | undefined) => requestId?.slice(0, 8);

export function describeFailure(status: number, reference?: string): string {
    if (status === 0) return "We can't reach the server. Check your connection and try again.";
    return `Something went wrong on our side. Please try again.${reference ? ` (Reference: ${reference})` : ""}`;
}

// For the inline "couldn't load" states.
export function failureText(error: unknown): string {
    const failed = error instanceof HttpErrorResponse && isFailure(error.status);
    return (failed && error.error?.message) || "Please try again.";
}
