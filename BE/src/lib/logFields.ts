import { scrub } from "./sanitize";

// The only fields that can be logged. Anything else is a compile error in an object literal and is
// dropped at runtime. Add a field here deliberately, and never one for a body, header, e-mail,
// address, discount code, password or token.
const FIELDS = {
    event: "text",
    // context
    requestId: "text",
    userId: "number",
    job: "text",
    runId: "text",
    stripeEventId: "text",
    // requests
    method: "text",
    route: "text",
    status: "number",
    durationMs: "number",
    origin: "text",
    limiter: "text",
    ip: "text",
    // orders and payments
    orderId: "number",
    paymentIntentId: "text",
    type: "text",
    from: "text",
    to: "text",
    actorType: "text",
    orderStatus: "text",
    reason: "text",
    source: "text",
    totalCents: "number",
    // jobs, outbox, startup
    outboxId: "number",
    attempt: "number",
    retryInMs: "number",
    runningForMs: "number",
    count: "number",
    failedCount: "number",
    codesLinked: "number",
    codesSnapshotted: "number",
    redemptionsCreated: "number",
    subject: "text",
    columns: "text",
    port: "number",
    // Excel exports / imports (never the filters: a search can hold an e-mail)
    kind: "text",
    rows: "number",
    problems: "number",
    dryRun: "text",
} as const;

type FieldName = keyof typeof FIELDS;
type FieldValue<K extends FieldName> = (typeof FIELDS)[K] extends "number" ? number : string;

export type LogFields = { [K in Exclude<FieldName, "event">]?: FieldValue<K> } & {
    event: string; // stable name from the event catalogue, e.g. "payment.fulfilled"
    err?: unknown; // always sanitized
};

const MAX_TEXT = 300;

function clean(kind: "text" | "number", value: unknown): string | number | undefined {
    if (kind === "number") {
        if (typeof value === "number" && Number.isFinite(value)) return value;
        return typeof value === "string" && /^\d{1,15}$/.test(value) ? Number(value) : undefined;
    }
    return typeof value === "string" || typeof value === "number" ? scrub(value).slice(0, MAX_TEXT) : undefined;
}

export function pickFields(input: object): Record<string, string | number> {
    const out: Record<string, string | number> = {};
    for (const [name, value] of Object.entries(input)) {
        if (!Object.prototype.hasOwnProperty.call(FIELDS, name)) continue;
        const safe = clean(FIELDS[name as FieldName], value);
        if (safe !== undefined) out[name] = safe;
    }
    return out;
}
