import { AsyncLocalStorage } from "node:async_hooks";

// What every log line of the current request or job run gets automatically (ERROR-LOGGING-PLAN.md 3.6).
export interface LogContext {
    requestId?: string;
    userId?: number;
    job?: string;
    runId?: string;
    stripeEventId?: string;
}

const storage = new AsyncLocalStorage<LogContext>();

// Replaces the current context rather than extending it: work that a request only triggers (e.g. the
// outbox) must not log under that request's id.
export function runWithLogContext<T>(context: LogContext, work: () => T): T {
    return storage.run({ ...context }, work);
}

// For values known later, e.g. userId after authentication. No effect outside a context.
export function addLogContext(values: LogContext): void {
    const current = storage.getStore();
    if (current) Object.assign(current, values);
}

export function getLogContext(): Readonly<LogContext> {
    return storage.getStore() ?? {};
}
