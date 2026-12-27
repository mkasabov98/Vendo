import { logger } from "./logger";

// Fatal problems: one log line, one alert, exit code 1 (ERROR-LOGGING-PLAN.md 3.3).

let exiting = false;
let started = false;

export const markStarted = () => void (started = true);

// Synchronous from start to exit, so nothing else runs in between: no request, timer, job or schema
// sync. Never await in here. logger.fatal blocks until the alert is sent (at most 2 s).
export function fatalExit(event: string, err: unknown, message: string): void {
    if (exiting) return;
    exiting = true;
    try {
        logger.fatal({ event, err }, message);
    } finally {
        process.exit(1);
    }
}

export function installCrashHandlers(): void {
    const onCrash = (err: unknown) => {
        try {
            // ts-node's type errors are compiler output without data, and unreadable as one line.
            const { name, diagnosticText } = (err ?? {}) as { name?: string; diagnosticText?: string };
            if (name === "TSError" && diagnosticText) process.stderr.write(`${diagnosticText}\n`);
        } finally {
            if (started) fatalExit("process.crash", err, "Unexpected crash, shutting down");
            else fatalExit("server.boot_failed", err, "The server could not start, shutting down");
        }
    };
    process.on("uncaughtException", onCrash);
    process.on("unhandledRejection", onCrash);
}
