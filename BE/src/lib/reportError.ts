import { randomUUID } from "node:crypto";
import * as Sentry from "@sentry/node";
import { SafeError } from "./sanitize";
import { sendBlocking } from "./sendBlocking";
import { createThrottle, LIMITS } from "./throttle";

// The only file that knows Sentry (ERROR-LOGGING-PLAN.md 3.1, 3.3). It receives what the logger
// already sanitized, never an original error object.

export type Severity = "error" | "fatal";
export type Reporter = (level: Severity, fields: Record<string, unknown>, message: string, err?: SafeError) => void;

export interface MonitoringOptions {
    dsn?: string;
    environment?: string;
    release?: string;
    onDeliveryFailure?: (reason: string) => void;
    transport?: Sentry.NodeOptions["transport"]; // tests
    sendFatal?: typeof sendBlocking; // tests
}

// Stricter than the SDK's own check, which prints an invalid DSN (perhaps a key pasted by mistake).
const DSN = /^https?:\/\/\w+@(\[[\da-fA-F:.]+\]|[\w.-]+)(:\d{1,5})?(\/[\w.-]+)*\/\d+$/;
const FATAL_SEND_MS = 2000;
const MAX_UNSENT = 20;
const SEND_BUFFER = 512; // the SDK's 64 silently drops the rest of a burst

let active = false;
let admit = createThrottle();
let sendLast: (event: Sentry.Event) => void = () => undefined;

export function startMonitoring(options: MonitoringOptions): "on" | "off" | "invalid" {
    active = false;
    admit = createThrottle();
    const dsn = options.dsn?.trim();
    if (!dsn) return "off";
    if (!DSN.test(dsn)) return "invalid";

    // Handed to Sentry but not confirmed yet. A crash would lose them, so they leave with the fatal one.
    const unsent = new Map<string, Sentry.Event>();

    const client = Sentry.init({
        dsn,
        environment: options.environment?.trim() || "development",
        release: options.release,
        transport: options.transport,
        transportOptions: { bufferSize: SEND_BUFFER },
        // The logger is the only sender. Sentry v11 would otherwise collect request bodies (passwords),
        // cookies, query strings and IPs, and hook into module loading.
        defaultIntegrations: false,
        enableRuntimeChannelInjection: false,
        dataCollection: {
            userInfo: false,
            cookies: false,
            httpHeaders: false,
            httpBodies: [],
            urlQueryParams: false,
            databaseQueryData: false,
            stackFrameVariables: false,
        },
        sendClientReports: false,
        // Explicit, because the SDK otherwise switches these on from SENTRY_* environment variables.
        spotlight: false,
        debug: false,
        tracesSampleRate: 0,
        traceLifecycle: "static", // in the default "stream" mode beforeSendTransaction is ignored
        beforeSendTransaction: () => null,
        // An allow-list as well: whatever a future SDK version adds is not sent.
        beforeSend: (event) => {
            const safe = {
                type: undefined,
                event_id: event.event_id,
                timestamp: event.timestamp,
                platform: event.platform,
                level: event.level,
                environment: event.environment,
                release: event.release,
                sdk: event.sdk,
                fingerprint: event.fingerprint,
                tags: event.tags,
                contexts: event.contexts?.vendo ? { vendo: event.contexts.vendo } : undefined,
                exception: event.exception,
            };
            if (unsent.size >= MAX_UNSENT) {
                // Make room with the oldest that is not about one payment or side effect.
                const oldest = [...unsent].find(([, held]) => !PER_CASE.test(String(held.tags?.event))) ?? [...unsent][0];
                unsent.delete(oldest[0]);
            }
            unsent.set(safe.event_id as string, safe);
            return safe;
        },
    });
    if (!client?.getDsn()) return "invalid";

    // Otherwise a wrong key or an outage means alerts that silently never arrive.
    let warnedAt = -Infinity;
    const delivered = (status?: number) => status !== undefined && status >= 200 && status < 300;
    const failed = (status?: number) => options.onDeliveryFailure?.(status ? `HTTP ${status}` : "no response");
    client.on("afterSendEvent", (event, response) => {
        if (delivered(response?.statusCode)) {
            unsent.delete(event.event_id as string);
            return;
        }
        if (Date.now() - warnedAt < 5 * 60_000) return;
        warnedAt = Date.now();
        failed(response?.statusCode);
    });

    const { protocol, publicKey, host, port, path, projectId } = client.getDsn();
    const base = `${protocol}://${host}${port ? `:${port}` : ""}${path ? `/${path}` : ""}`;
    const url = `${base}/api/${projectId}/envelope/?sentry_version=7&sentry_key=${publicKey}`;
    const { environment, release } = client.getOptions();
    sendLast = (event) => {
        const events = [...unsent.values(), { ...event, environment, release }];
        const status = (options.sendFatal ?? sendBlocking)(url, events, FATAL_SEND_MS);
        if (!delivered(status)) failed(status);
    };

    active = true;
    return "on";
}

// Each affected payment, outbox row or alert is its own issue, so each customer notifies.
const PER_CASE = /^(payment|outbox|alert)\./;
const TAGS = ["requestId", "orderId", "paymentIntentId", "outboxId", "job", "route"];

// What an alert is about, besides the event: a job and/or one payment, row, order or alert.
function subjectOf(event: string, fields: Record<string, unknown>): string {
    const id =
        fields.paymentIntentId ??
        fields.outboxId ??
        fields.orderId ??
        (PER_CASE.test(event) ? (fields.stripeEventId ?? fields.subject) : undefined);
    const job = PER_CASE.test(event) ? undefined : fields.job;
    return [job, id].filter((part) => part !== undefined).join(", ");
}

// Each kind has its own hourly budget. A failed refund is not the same kind as a failed e-mail, and
// one job is not another.
function kindOf(event: string, fields: Record<string, unknown>): { kind: string; perHour: number } {
    let kind = event;
    if ((event === "outbox.failed" || event === "alert.admin") && fields.type) kind += `:${fields.type}`;
    if (!PER_CASE.test(event) && fields.job) kind += `:${fields.job}`;
    const money = kind.startsWith("payment.") || kind.startsWith("outbox.failed:refund.");
    return { kind, perHour: money ? LIMITS.perHour.money : LIMITS.perHour.other };
}

// The first stack line in our own code: tells two bugs on the same route apart.
const origin = (err?: SafeError) =>
    err?.stack?.split("\n").find((line) => line.startsWith("    at ") && !/node_modules|node:/.test(line)) ?? "";

export const reportError: Reporter = (level, fields, message, err) => {
    if (!active) return;
    const event = String(fields.event);
    const subject = subjectOf(event, fields);

    if (level === "fatal") return sendFatal(describe(fields, message, subject, 0, err));

    const { kind, perHour } = kindOf(event, fields);
    const problem = [event, subject, fields.route, err?.type, err?.code, origin(err)].join("|");
    const { action, suppressed } = admit(problem, kind, perHour);
    if (action === "drop") return;
    if (action === "send") return send(describe(fields, message, subject, suppressed, err));

    // The budget ran out. The hour is in the subject, so the next time is a new issue and notifies again.
    const which = `${kind}, ${new Date().toISOString().slice(0, 13)}h UTC`;
    send(describe({ event: "monitoring.alerts_capped" }, "Too many alerts of one kind: paused for up to an hour, see the logs", which, 0));
};

// Everything an alert contains, built only from sanitized values.
function describe(fields: Record<string, unknown>, message: string, subject: string, suppressed: number, err?: SafeError) {
    const event = String(fields.event);
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { ip, origin: requestOrigin, ...details } = fields; // stays in our own logs

    const tags: Record<string, string | number> = { event };
    for (const name of TAGS) if (details[name] !== undefined) tags[name] = details[name] as string | number;

    const about = subject ? `${message} (${subject})` : message;
    const type = err?.type ?? event;
    // The subject goes first, so two alerts about two payments never share a title.
    const value = !err ? about : subject ? `${about}: ${err.message}` : err.message;
    return {
        type,
        value,
        stack: err?.stack ?? `${type}: ${value}`,
        tags,
        fingerprint: err ? [event, subject || "-", "{{ default }}"] : [event, subject || "-"],
        contexts: { vendo: { ...details, message, code: err?.code, stripeRequestId: err?.requestId, suppressed } },
    };
}
type Alert = ReturnType<typeof describe>;

function send({ type, value, stack, tags, fingerprint, contexts }: Alert) {
    // A new Error, so no property of the original can travel. Not captureMessage: its alerts are
    // titled "<anonymous>".
    const clean = new Error(value);
    clean.name = type;
    clean.stack = stack;

    Sentry.withScope((scope) => {
        scope.setLevel("error");
        scope.setTags(tags);
        scope.setContext("vendo", contexts.vendo);
        scope.setFingerprint(fingerprint);
        Sentry.captureException(clean);
    });
}

// Not through the SDK: it sends asynchronously, and the process must not run on while it does.
function sendFatal({ type, value, stack, tags, fingerprint, contexts }: Alert) {
    sendLast({
        event_id: randomUUID().replace(/-/g, ""),
        timestamp: Date.now() / 1000,
        platform: "node",
        level: "fatal",
        tags,
        fingerprint,
        contexts,
        exception: { values: [{ type, value, stacktrace: { frames: Sentry.defaultStackParser(stack) }, mechanism: { type: "generic", handled: false } }] },
    });
}

// Resolves when everything is sent, or after the timeout.
export async function flushMonitoring(timeoutMs: number): Promise<void> {
    if (active) await Sentry.flush(timeoutMs);
}
