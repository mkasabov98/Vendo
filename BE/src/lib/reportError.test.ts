import * as Sentry from "@sentry/node";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runWithLogContext } from "./logContext";
import { createLogger } from "./logger";
import { flushMonitoring, reportError, startMonitoring } from "./reportError";

// Everything that would leave the machine.
let sent: string[];
let statusCode: number;
let failures: string[];
const transport = (options: Parameters<typeof Sentry.createTransport>[0]) =>
    Sentry.createTransport(options, async (request) => {
        sent.push(typeof request.body === "string" ? request.body : new TextDecoder().decode(request.body));
        return { statusCode };
    });

const events = () =>
    sent
        .flatMap((body) => body.split("\n"))
        .map((line) => {
            try {
                return JSON.parse(line);
            } catch {
                return {};
            }
        })
        .filter((item) => item.event_id && item.exception)
        // an unconfirmed alert is sent again with a fatal one: Sentry drops the repeat by event_id
        .filter((item, i, all) => all.findIndex((other) => other.event_id === item.event_id) === i);

const quiet = { write: () => undefined };
const makeLogger = (level = "info") => createLogger({ level, destination: quiet, report: reportError });

beforeEach(() => {
    sent = [];
    failures = [];
    statusCode = 200;
    startMonitoring({
        dsn: "http://key@127.0.0.1:9/1",
        environment: "test",
        transport,
        sendFatal: (_url, batch) => {
            batch.forEach((event) => sent.push(JSON.stringify(event)));
            return statusCode;
        },
        onDeliveryFailure: (reason) => failures.push(reason),
    });
});
afterEach(async () => {
    await flushMonitoring(1000);
    vi.restoreAllMocks();
});

describe("what reaches Sentry", () => {
    it("only error and fatal", async () => {
        const logger = makeLogger();
        logger.debug({ event: "d" });
        logger.info({ event: "i" });
        logger.warn({ event: "w" });
        logger.error({ event: "e" });
        logger.fatal({ event: "f" });
        await flushMonitoring(1000);
        expect(events().map((e) => [e.level, e.tags.event])).toEqual([["error", "e"], ["fatal", "f"]]);
    });

    it("also when logging is silent: LOG_LEVEL must not switch alerts off", async () => {
        makeLogger("silent").error({ event: "e" });
        await flushMonitoring(1000);
        expect(events()).toHaveLength(1);
    });

    it("none of the planted secrets, and nothing Sentry would collect itself", async () => {
        Sentry.setUser({ email: "user@example.com", ip_address: "10.1.2.3" });
        Sentry.addBreadcrumb({ message: "CRUMB_SECRET" });
        Sentry.setExtra("body", "EXTRA_SECRET");
        const err = Object.assign(new Error("failed for victim@example.com password: hunter two"), {
            sql: "INSERT_SECRET",
            parameters: ["$2b$10$HASHSECRET"],
        });
        (makeLogger().error as (fields: object, message: string) => void)(
            { event: "e", err, password: "FIELD_SECRET", ip: "10.9.8.7" },
            "for amy@example.com",
        );
        await flushMonitoring(1000);
        expect(events()).toHaveLength(1);
        expect(sent.join("")).not.toMatch(/example\.com|hunter|_SECRET|HASHSECRET|10\.1\.2\.3|10\.9\.8\.7/);
        for (const key of ["user", "request", "breadcrumbs", "extra", "server_name", "modules"]) expect(events()[0]).not.toHaveProperty(key);
    });

    it("ids as searchable tags, and the stack", async () => {
        runWithLogContext({ requestId: "r1" }, () =>
            makeLogger().error({ event: "payment.fulfil_failed", orderId: 7, paymentIntentId: "pi_1", err: new TypeError("boom") }),
        );
        await flushMonitoring(1000);
        const [event] = events();
        expect(event.tags).toMatchObject({ event: "payment.fulfil_failed", requestId: "r1", orderId: 7, paymentIntentId: "pi_1" });
        expect(event.exception.values[0].type).toBe("TypeError");
        expect(JSON.stringify(event.exception.values[0].stacktrace.frames)).toContain("reportError.test.ts");
    });

    it("a readable title when there is no error object (was <anonymous>)", async () => {
        makeLogger().error({ event: "payment.without_fulfillable_order", paymentIntentId: "pi_9" }, "Paid without an order");
        await flushMonitoring(1000);
        expect(events()[0].exception.values[0]).toMatchObject({ type: "payment.without_fulfillable_order", value: "Paid without an order (pi_9)" });
    });
});

describe("how often", () => {
    it("300 equal errors are 1 event", async () => {
        const logger = makeLogger();
        for (let i = 0; i < 300; i++) logger.error({ event: "job.failed", job: "outbox", err: new Error("db down") });
        await flushMonitoring(1000);
        expect(events()).toHaveLength(1);
    });

    it("each affected payment is its own issue", async () => {
        const logger = makeLogger();
        for (let i = 0; i < 50; i++) for (const id of ["pi_A", "pi_B", "pi_C"]) logger.error({ event: "payment.fulfil_failed", paymentIntentId: id });
        await flushMonitoring(1000);
        expect(events()).toHaveLength(3);
        expect(new Set(events().map((e) => e.fingerprint.join())).size).toBe(3);
    });

    it("two bugs at different places on one route are two events", async () => {
        const logger = makeLogger();
        logger.error({ event: "http.unhandled_error", route: "/x", err: new TypeError("first") });
        logger.error({ event: "http.unhandled_error", route: "/x", err: new TypeError("second") });
        await flushMonitoring(1000);
        expect(events()).toHaveLength(2);
    });

    it("fatal is never held back", async () => {
        const logger = makeLogger();
        for (let i = 0; i < 3; i++) logger.fatal({ event: "process.crash" });
        await flushMonitoring(1000);
        expect(events()).toHaveLength(3);
    });
});

describe("when Sentry is not there", () => {
    it("says so when an alert is rejected", async () => {
        statusCode = 401;
        makeLogger().error({ event: "e" });
        await flushMonitoring(1000);
        await vi.waitFor(() => expect(failures).toEqual(["HTTP 401"]));
    });

    it("does nothing without a DSN", async () => {
        expect(startMonitoring({ dsn: " ", transport })).toBe("off");
        makeLogger().error({ event: "e" });
        await flushMonitoring(1000);
        expect(sent).toEqual([]);
    });

    it("reports an invalid DSN instead of failing", () => {
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        expect(startMonitoring({ dsn: "not a dsn", transport })).toBe("invalid");
        expect(() => makeLogger().error({ event: "e" })).not.toThrow();
    });

    it("still reports when stdout is broken", async () => {
        vi.spyOn(process.stderr, "write").mockImplementation(() => true);
        const broken = {
            write: () => {
                throw new Error("EPIPE");
            },
        };
        createLogger({ destination: broken, report: reportError }).error({ event: "e" });
        await flushMonitoring(1000);
        expect(events()).toHaveLength(1);
    });
});

describe("different problems never hide each other", () => {
    it("failed e-mails cannot hide a payment alert", async () => {
        const logger = makeLogger();
        for (let i = 1; i <= 200; i++) {
            logger.error({ event: "outbox.failed", type: "email.order_status", outboxId: i });
            logger.error({ event: "alert.admin", subject: `Side effect failed #${i}` });
        }
        logger.error({ event: "payment.without_fulfillable_order", paymentIntentId: "pi_victim" });
        await flushMonitoring(1000);
        expect(events().map((e) => e.tags.paymentIntentId)).toContain("pi_victim");
    });

    it("failed e-mails cannot hide a failed refund", async () => {
        const logger = makeLogger();
        for (let i = 1; i <= 200; i++) logger.error({ event: "outbox.failed", type: "email.order_status", outboxId: i });
        logger.error({ event: "outbox.failed", type: "refund.order", outboxId: 999 });
        await flushMonitoring(1000);
        expect(events().map((e) => e.tags.outboxId)).toContain(999);
    });

    it("one kind of payment failure cannot hide another", async () => {
        const logger = makeLogger();
        for (let i = 1; i <= 200; i++) logger.error({ event: "payment.fulfil_failed", paymentIntentId: `pi_${i}` });
        logger.error({ event: "payment.without_fulfillable_order", paymentIntentId: "pi_victim" });
        await flushMonitoring(1000);
        expect(events().map((e) => e.tags.paymentIntentId)).toContain("pi_victim");
    });

    it("a flood of 500s cannot hide a stopped job", async () => {
        const logger = makeLogger();
        for (let i = 1; i <= 200; i++) logger.error({ event: "http.unhandled_error", route: `/r${i}` });
        logger.error({ event: "job.failed", job: "reconciliation" });
        await flushMonitoring(1000);
        expect(events().map((e) => e.tags.job)).toContain("reconciliation");
    });

    it("two jobs failing the same way are two issues", async () => {
        const logger = makeLogger();
        const err = new Error("db down");
        for (const job of ["outbox", "reconciliation"]) logger.error({ event: "job.failed", job, err });
        await flushMonitoring(1000);
        expect(events().map((e) => e.tags.job)).toEqual(["outbox", "reconciliation"]);
        expect(new Set(events().map((e) => e.fingerprint.join())).size).toBe(2);
    });
});

describe("fatal", () => {
    it("takes alerts along that were not delivered yet", async () => {
        statusCode = 500;
        const logger = makeLogger();
        logger.error({ event: "payment.fulfil_failed", paymentIntentId: "pi_pending" });
        await flushMonitoring(1000);
        sent = [];
        logger.fatal({ event: "process.crash" });
        expect(sent.join("")).toContain("pi_pending");
        expect(sent.join("")).toContain("process.crash");
    });

    it("does not resend what was delivered", async () => {
        const logger = makeLogger();
        logger.error({ event: "payment.fulfil_failed", paymentIntentId: "pi_done" });
        await flushMonitoring(1000);
        await new Promise((resolve) => setTimeout(resolve, 10));
        sent = [];
        logger.fatal({ event: "process.crash" });
        expect(sent.join("")).not.toContain("pi_done");
    });
});

describe("titles", () => {
    it("name the payment, also when there is an error", async () => {
        const logger = makeLogger();
        for (const id of ["pi_A", "pi_B"]) logger.error({ event: "payment.fulfil_failed", paymentIntentId: id, err: new Error("db down") }, "Fulfilment failed");
        await flushMonitoring(1000);
        expect(events().map((e) => e.exception.values[0].value)).toEqual(["Fulfilment failed (pi_A): db down", "Fulfilment failed (pi_B): db down"]);
    });

    it("name the job", async () => {
        makeLogger().error({ event: "job.failed", job: "reconciliation", err: new Error("db down") }, "Job failed");
        await flushMonitoring(1000);
        expect(events()[0].exception.values[0].value).toBe("Job failed (reconciliation): db down");
    });
});

describe("found in review", () => {
    afterEach(() => void vi.useRealTimers());

    it("payments that keep failing do not use up the budget of a new one", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        const logger = makeLogger();
        for (let round = 0; round < 11; round++) {
            for (let i = 0; i < 6; i++) logger.error({ event: "payment.fulfil_failed", paymentIntentId: `pi_${i}` });
            vi.setSystemTime(Date.now() + 5 * 60_000 + 1);
        }
        logger.error({ event: "payment.fulfil_failed", paymentIntentId: "pi_seventh" });
        await flushMonitoring(1000);
        expect(events().map((e) => e.tags.paymentIntentId)).toContain("pi_seventh");
    });

    it("one job cannot use up the budget of another", async () => {
        const logger = makeLogger();
        for (let i = 0; i < 100; i++) logger.error({ event: "job.failed", job: "outbox", orderId: i });
        logger.error({ event: "job.failed", job: "reconciliation" });
        await flushMonitoring(1000);
        expect(events().map((e) => e.tags.job)).toContain("reconciliation");
    });

    it("more than 64 alerts at once are all sent (the SDK's default buffer drops the rest)", async () => {
        const logger = makeLogger();
        for (let i = 0; i < 60; i++) logger.error({ event: "payment.fulfil_failed", paymentIntentId: `pi_${i}` });
        for (let i = 0; i < 30; i++) logger.error({ event: "outbox.failed", type: "email.order_status", outboxId: i });
        logger.error({ event: "outbox.failed", type: "refund.order", outboxId: 999 });
        await flushMonitoring(1000);
        expect(events().map((e) => e.tags.outboxId)).toContain(999);
    });

    it.each(["job.failed", "http.unhandled_error"])("two payments are two alerts with two titles in %s", async (event) => {
        const logger = makeLogger();
        const err = new Error("db down");
        for (const id of ["pi_A", "pi_B"]) logger.error({ event, job: "reconciliation", paymentIntentId: id, err }, "Failed");
        await flushMonitoring(1000);
        expect(new Set(events().map((e) => e.exception.values[0].value)).size).toBe(2);
    });

    it("two payments known only by their Stripe event are two alerts", async () => {
        const logger = makeLogger();
        for (const id of ["evt_A", "evt_B"]) logger.error({ event: "payment.fulfil_failed", stripeEventId: id });
        await flushMonitoring(1000);
        expect(events()).toHaveLength(2);
    });

    it("a crash takes an undelivered payment alert along, past a flood of others", async () => {
        statusCode = 503;
        const logger = makeLogger();
        logger.error({ event: "payment.fulfil_failed", paymentIntentId: "pi_pending" });
        for (let i = 0; i < 25; i++) logger.error({ event: "http.unhandled_error", route: `/r${i}` });
        await flushMonitoring(1000);
        sent = [];
        logger.fatal({ event: "process.crash" });
        expect(sent.join("")).toContain("pi_pending");
    });
});

describe("R1: an invalid DSN is never printed", () => {
    it.each([
        "sk_live_SECRETVALUE",
        "https://sk_live_SECRETVALUE",
        "https://SECRETVALUE@host/notanumber",
        "ftp://SECRETVALUE@host/1",
        "https://SECRETVALUE@host:port/1",
    ])("%s", (dsn) => {
        const spies = (["log", "info", "warn", "error", "debug"] as const).map((name) => vi.spyOn(console, name).mockImplementation(() => undefined));
        expect(startMonitoring({ dsn, transport })).toBe("invalid");
        expect(JSON.stringify(spies.flatMap((spy) => spy.mock.calls))).not.toContain("SECRETVALUE");
    });

    it.each(["https://abc123@o1.ingest.de.sentry.io/450123", "http://key@127.0.0.1:9/1", "https://key@sentry.example.com/sub/path/7", "http://key@localhost:8000/2"])(
        "accepts %s",
        (dsn) => expect(startMonitoring({ dsn, transport })).toBe("on"),
    );
});

describe("admin alerts", () => {
    it("repaired orders cannot hide a refunded one", async () => {
        const logger = makeLogger();
        for (let i = 0; i < 100; i++) logger.error({ event: "alert.admin", type: "fulfilled_by_reconciliation", orderId: i });
        logger.error({ event: "alert.admin", type: "refunded_by_reconciliation", orderId: 999 });
        await flushMonitoring(1000);
        expect(events().map((e) => e.tags.orderId)).toContain(999);
    });
});
