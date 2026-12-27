import { randomUUID } from "node:crypto";
import { runWithLogContext } from "./logContext";
import { logger } from "./logger";

// Background jobs log under their own id, never under the request that happened to trigger them
// (ERROR-LOGGING-PLAN.md 3.6).
export const runAsJob = <T>(job: string, work: () => T): T => runWithLogContext({ job, runId: randomUUID().slice(0, 8) }, work);

// A job that never overlaps with itself stops for good, and silently, when one run hangs (e.g. a call
// without a timeout). Call this whenever a run is skipped because the last one is still running.
export function createBusyReporter(job: string, limits: { warnAfterMs: number; stuckAfterMs: number }) {
    let loggedAt = -Infinity;
    let loggedStuck = false;

    return (runningSince: number) => {
        const now = Date.now();
        const runningForMs = now - runningSince;
        if (runningForMs < limits.warnAfterMs) return; // normal for a long batch
        const stuck = runningForMs >= limits.stuckAfterMs;
        if (now - loggedAt < limits.warnAfterMs && stuck === loggedStuck) return;
        loggedAt = now;
        loggedStuck = stuck;

        if (stuck) logger.error({ event: "job.stuck", job, runningForMs }, "A job is stuck: it will not run again until a restart");
        else logger.warn({ event: "job.skipped_still_running", job, runningForMs }, "Skipped: the last run is still running");
    };
}
