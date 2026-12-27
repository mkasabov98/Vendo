import pino from "pino";
import { getLogContext } from "./logContext";
import { LogFields, pickFields } from "./logFields";
import { createStdout } from "./output";
import { reportError, Reporter } from "./reportError";
import { sanitizeError, scrub } from "./sanitize";

// The only logger of the app (ERROR-LOGGING-PLAN.md 3.1).
//
//   logger.error({ event: "payment.fulfil_failed", paymentIntentId, err }, "Fulfilment failed");
//
// fatal is for fatalExit() only: with Sentry on, it freezes the process until the alert is sent.
//
// The Pino instance is deliberately not exported: child(), bindings and printf arguments would all
// bypass the field list and the sanitizer.

const LEVELS = ["debug", "info", "warn", "error", "fatal"] as const;
export type LogLevel = (typeof LEVELS)[number];
export type Logger = Record<LogLevel, (fields: LogFields, message?: string) => void>;

export interface LoggerOptions {
    level?: string;
    format?: string;
    release?: string;
    destination?: pino.DestinationStream; // tests
    report?: Reporter; // receives error and fatal, whatever the log level
}

// Trimmed: `set X=value && ...` on Windows leaves a trailing space.
const setting = (value?: string) => value?.trim().toLowerCase() ?? "";

function prettyFormatter(toTerminal: boolean): ((line: string) => string) | undefined {
    let pretty;
    try {
        // A dev dependency, so it is only loaded on demand. A formatter, not a stream or transport:
        // those write later, and can lose the last lines when the process exits.
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        pretty = require("pino-pretty");
    } catch {
        process.stderr.write("LOG_FORMAT=pretty needs the dev dependency pino-pretty; logging JSON instead\n");
        return undefined;
    }
    return pretty.prettyFactory({
        messageKey: "message",
        ignore: "service,release",
        translateTime: "SYS:HH:MM:ss.l",
        colorize: toTerminal && process.stdout.isTTY === true,
    });
}

export function createLogger(options: LoggerOptions = {}): Logger {
    const requested = setting(options.level);
    const level = [...LEVELS, "silent"].includes(requested) ? requested : "info";
    const pretty = setting(options.format) === "pretty" ? prettyFormatter(!options.destination) : undefined;
    const stdout = options.destination ? undefined : createStdout();
    let last = false; // the fatal line, after which the process exits
    const destination: pino.DestinationStream = {
        write(json) {
            const line = pretty ? pretty(json) : json;
            if (!stdout) options.destination.write(line);
            else if (last) stdout.writeLast(line);
            else stdout.write(line);
        },
    };

    const config: pino.LoggerOptions = {
        level,
        messageKey: "message",
        base: { service: "vendo-api", ...(options.release && { release: options.release }) },
        timestamp: pino.stdTimeFunctions.isoTime, // Railway and humans read ISO
        formatters: { level: (label) => ({ level: label }) }, // Railway needs the word, not 30
        serializers: { err: (err) => err }, // already sanitized; Pino's own would copy every property
    };
    const output = pino(config, destination);

    const write = (at: LogLevel, input: unknown, message: unknown) => {
        try {
            const alert = (at === "error" || at === "fatal") && options.report ? at : undefined;
            const enabled = output.isLevelEnabled(at);
            if (!enabled && !alert) return;

            // Callers can pass anything at runtime: catch variables are `any` in this tsconfig.
            const isError = input instanceof Error;
            const given = !isError && typeof input === "object" && input !== null ? input : {};
            const thrown = isError ? input : (given as { err?: unknown }).err;

            const fields: Record<string, unknown> = { ...pickFields(getLogContext()), ...pickFields(given) };
            fields.event ??= "app.error";
            const err = thrown === undefined ? undefined : sanitizeError(thrown);
            const text = scrub(typeof input === "string" ? input : (message ?? fields.event));

            try {
                last = at === "fatal";
                if (enabled) output[at](err ? { ...fields, err } : { ...fields }, text);
            } finally {
                last = false;
                if (alert) options.report(alert, fields, text, err); // also when stdout is broken
            }
        } catch {
            process.stderr.write(`[logger] could not write a ${at} line\n`); // never break the caller
        }
    };

    return {
        debug: (fields, message) => write("debug", fields, message),
        info: (fields, message) => write("info", fields, message),
        warn: (fields, message) => write("warn", fields, message),
        error: (fields, message) => write("error", fields, message),
        fatal: (fields, message) => write("fatal", fields, message),
    };
}

export const logger = createLogger({
    level: process.env.LOG_LEVEL,
    format: process.env.LOG_FORMAT,
    release: process.env.RAILWAY_GIT_COMMIT_SHA?.slice(0, 7),
    report: reportError,
});
