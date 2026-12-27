import { HttpErrorResponse } from "@angular/common/http";
import { ErrorHandler, Injectable } from "@angular/core";
import { environment } from "../../../environments/environment";
import type { Report } from "./sentry";

// Sends unexpected browser errors to Sentry (ERROR-LOGGING-PLAN.md 3.5). Without a DSN nothing is
// loaded and nothing is sent.

const DSN = /^https?:\/\/\w+@(\[[\da-fA-F:.]+\]|[\w.-]+)(:\d{1,5})?(\/[\w.-]+)*\/\d+$/;
const PER_PAGE_LOAD = 10;
const REPEAT_AFTER_MS = 5 * 60_000;
const STORAGE_KEY = "vendo.reported";
// Ad blockers, browser noise, and other sites' scripts that hide their details.
const NOISE = [/Failed to load Stripe\.js/, /ResizeObserver loop/, /^Script error\.?$/];

let loading: Promise<typeof import("./sentry") | null> | undefined;
let sentThisPage = 0;

function load(dsn: string) {
    return (loading ??= import("./sentry").then(
        (sentry) => {
            sentry.start(dsn, environment.production ? "production" : "development");
            return sentry;
        },
        () => {
            loading = undefined; // e.g. offline: try again at the next error
            return null;
        },
    ));
}

// Once per problem per 5 minutes in a tab, also across reloads (people reload when something is broken).
// The key is hashed: it can hold an error message, and storage is no place for that.
function isRepeat(problem: string): boolean {
    let hash = 0;
    for (let i = 0; i < problem.length; i++) hash = (Math.imul(hash, 31) + problem.charCodeAt(i)) | 0;
    const now = Date.now();
    try {
        const seen: Record<string, number> = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || "{}");
        if (now - (seen[hash] ?? 0) < REPEAT_AFTER_MS) return true;
        const recent = Object.fromEntries(Object.entries(seen).filter(([, at]) => now - at < REPEAT_AFTER_MS));
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ ...recent, [hash]: now }));
    } catch {
        // no storage (private mode, blocked): the limit per page load still holds
    }
    return false;
}

export function report(error: unknown, tags: Record<string, string> = { event: "browser.error" }, fingerprint?: string[]): void {
    try {
        const dsn: string = environment.SENTRY_DSN.trim();
        if (!DSN.test(dsn) || sentThisPage >= PER_PAGE_LOAD) return;

        const message = error instanceof Error ? error.message : "not an Error";
        if (NOISE.some((pattern) => pattern.test(message))) return;
        const origin = error instanceof Error ? error.stack?.split("\n").find((line) => /:\d+:\d+\)?$/.test(line)) : undefined;
        if (origin && /(chrome|moz|safari-web)-extension:\/\//.test(origin)) return; // the visitor's extensions
        if (isRepeat(fingerprint?.join("|") ?? `${tags["event"]}|${message}|${origin}`)) return;

        sentThisPage++;
        const details: Report = { error, tags, fingerprint };
        // In a new task, not just a promise: errors from rejected promises arrive after zone.js has drained
        // its microtasks, and a promise chained there waits until some other task happens to run.
        setTimeout(() => {
            void load(dsn)
                .then((sentry) => sentry?.send(details))
                .catch(() => undefined);
        });
    } catch {
        // reporting must never cause an error itself
    }
}

@Injectable()
export class AppErrorHandler implements ErrorHandler {
    handleError(error: unknown): void {
        console.error(error);
        const cause = (error as { rejection?: unknown } | null)?.rejection ?? error; // zone.js wraps rejected promises
        if (cause instanceof HttpErrorResponse) return; // reported by apiFailureInterceptor, if it was ours
        report(cause);
    }
}
