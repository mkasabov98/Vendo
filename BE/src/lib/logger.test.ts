import { Writable } from "node:stream";
import { DatabaseError } from "sequelize";
import { describe, expect, it, vi } from "vitest";
import { runWithLogContext } from "./logContext";
import { createLogger, Logger, LoggerOptions } from "./logger";

// Everything written, as text and parsed.
function capture(options: LoggerOptions = {}) {
    let text = "";
    const logger = createLogger({ format: "json", level: "debug", ...options, destination: { write: (chunk: string) => void (text += chunk) } });
    return {
        logger,
        text: () => text,
        lines: () => text.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)),
    };
}

// For what TypeScript would reject but can still arrive at runtime (values typed `any`).
const untyped = (logger: Logger) => logger as unknown as Record<"info" | "error", (...args: unknown[]) => void>;

describe("logger: format", () => {
    it("writes the fields Railway reads", () => {
        const { logger, lines } = capture();
        logger.info({ event: "payment.fulfilled", orderId: 2, paymentIntentId: "pi_1" }, "Order fulfilled");
        const [line] = lines();
        expect(line).toMatchObject({ level: "info", service: "vendo-api", event: "payment.fulfilled", orderId: 2, paymentIntentId: "pi_1", message: "Order fulfilled" });
        expect(Date.parse(line.time)).not.toBeNaN();
        expect(line).not.toHaveProperty("pid");
        expect(line).not.toHaveProperty("msg");
    });

    it("uses the event as message when none is given", () => {
        const { logger, lines } = capture();
        logger.warn({ event: "outbox.retry" });
        expect(lines()[0].message).toBe("outbox.retry");
    });

    it.each(["debug", "info", "warn", "error", "fatal"] as const)("writes %s as a word", (level) => {
        const { logger, lines } = capture();
        logger[level]({ event: "x" });
        expect(lines()[0].level).toBe(level);
    });

    it("includes the release when known", () => {
        const { logger, lines } = capture({ release: "21e587a" });
        logger.info({ event: "x" });
        expect(lines()[0].release).toBe("21e587a");
    });
});

describe("logger: only safe data", () => {
    it("drops fields that are not on the list", () => {
        const { logger, text } = capture();
        untyped(logger).info({ event: "x", password: "Plain123!", email: "a@example.com", body: { token: "T0KEN" }, headers: "HEADER" });
        expect(text()).not.toMatch(/Plain123|example\.com|T0KEN|HEADER|password|body/);
    });

    it("drops values of the wrong type", () => {
        const { logger, lines } = capture();
        untyped(logger).info({ event: "x", orderId: { secret: 1 }, userId: "bob@example.com", reason: { body: "B" }, status: NaN });
        for (const key of ["orderId", "userId", "reason", "status"]) expect(lines()[0]).not.toHaveProperty(key);
    });

    it("accepts numeric strings for ids, as route params and MySQL return them", () => {
        const { logger, lines } = capture();
        untyped(logger).info({ event: "x", orderId: "42" });
        expect(lines()[0].orderId).toBe(42);
    });

    it("does not take built-in property names for fields", () => {
        const { logger, text } = capture();
        untyped(logger).info({ event: "x", constructor: "C_VALUE", toString: "T_VALUE" });
        expect(text()).not.toMatch(/C_VALUE|T_VALUE/);
    });

    it("scrubs and shortens text", () => {
        const { logger, lines, text } = capture();
        logger.info({ event: "x", reason: `sent to bob@example.com ${"word ".repeat(200)}` }, "for amy@example.com");
        expect(text()).not.toContain("example.com");
        expect(lines()[0].reason.length).toBeLessThanOrEqual(300);
    });

    it("cannot be used to overwrite level, time or service", () => {
        const { logger, lines } = capture();
        untyped(logger).info({ event: "x", level: "fatal", service: "evil", time: "never" });
        expect(lines()[0]).toMatchObject({ level: "info", service: "vendo-api" });
        expect(lines()[0].time).not.toBe("never");
    });

    it("sanitizes a database error", () => {
        const parent = Object.assign(new Error("bad value"), { code: "ER_X", sql: "INSERT INTO Users", parameters: ["a@example.com", "HASH"] });
        const { logger, lines, text } = capture();
        logger.error({ event: "http.unhandled_error", err: new DatabaseError(parent as never) });
        expect(lines()[0].err).toMatchObject({ type: "SequelizeDatabaseError", code: "ER_X" });
        expect(lines()[0].err.stack).toContain("    at ");
        expect(text()).not.toMatch(/example\.com|HASH|INSERT INTO/);
    });

    it("does not quote a malformed login body", () => {
        const { logger, text } = capture();
        try {
            JSON.parse('{"password":Plain123!}');
        } catch (err) {
            logger.error({ event: "x", err });
        }
        expect(text()).toContain("Could not parse input");
        expect(text()).not.toContain("Plain");
    });

    it("sanitizes an error passed on its own", () => {
        const { logger, lines, text } = capture();
        untyped(logger).error(Object.assign(new Error("failed for a@example.com"), { payload: "BODY" }));
        expect(lines()[0]).toMatchObject({ event: "app.error", err: { type: "Error" } });
        expect(text()).not.toMatch(/example\.com|BODY/);
    });

    it("does not interpolate extra arguments", () => {
        const { logger, text } = capture();
        untyped(logger).info({ event: "x" }, "value %s %o", "SECRET_ARG", { p: "SECRET_OBJ" });
        expect(text()).not.toMatch(/SECRET_ARG|SECRET_OBJ/);
    });

    it("accepts plain text", () => {
        const { logger, lines } = capture();
        untyped(logger).info("hello a@example.com");
        expect(lines()[0].message).toBe("hello [email]");
    });

    it("writes one line, whatever the input", () => {
        const { logger, text } = capture();
        logger.info({ event: "x", reason: "a\nb" }, 'c\r\n{"level":"fatal"}');
        expect(text().trim().split("\n")).toHaveLength(1);
    });
});

describe("logger: context", () => {
    it("adds the current context", () => {
        const { logger, lines } = capture();
        runWithLogContext({ requestId: "r1", userId: 7 }, () => logger.info({ event: "x" }));
        expect(lines()[0]).toMatchObject({ requestId: "r1", userId: 7 });
    });

    it("lets an explicit field win, but not an empty one", () => {
        const { logger, lines } = capture();
        runWithLogContext({ userId: 7 }, () => {
            logger.info({ event: "x", userId: 9 });
            logger.info({ event: "x", userId: undefined });
        });
        expect(lines().map((line) => line.userId)).toEqual([9, 7]);
    });
});

describe("logger: settings", () => {
    it.each([
        ["warn", 1],
        [" WARN ", 1], // `set X=warn && ...` on Windows leaves a trailing space
        ["silent", 0],
        ["nonsense", 2], // falls back to info instead of failing at startup
        ["", 2],
    ])("LOG_LEVEL %j writes %i of debug, info, warn", (level, expected) => {
        const { logger, lines } = capture({ level });
        logger.debug({ event: "d" });
        logger.info({ event: "i" });
        logger.warn({ event: "w" });
        expect(lines()).toHaveLength(expected);
    });

    it("pretty is readable and still safe", async () => {
        let text = "";
        // pino-pretty needs a real stream
        const destination = new Writable({ write: (chunk, _encoding, done) => ((text += chunk), done()) });
        const logger = createLogger({ format: " pretty ", destination });
        logger.error({ event: "x", orderId: 5, err: new Error("for a@example.com") }, "It failed");
        await vi.waitFor(() => expect(text).toMatch(/logger\.test\.ts:\d+:\d+/));
        expect(text).toContain("ERROR");
        expect(text).toContain("It failed");
        expect(text).toMatch(/orderId.*5/);
        expect(text).not.toContain("example.com");
    });

    it("never throws into the caller", () => {
        vi.spyOn(process.stderr, "write").mockImplementation(() => true);
        const logger = createLogger({
            format: "json",
            destination: {
                write: () => {
                    throw new Error("stdout is gone");
                },
            },
        });
        expect(() => logger.error({ event: "x" })).not.toThrow();
        expect(() => untyped(capture().logger).info(null)).not.toThrow();
        vi.restoreAllMocks();
    });
});
