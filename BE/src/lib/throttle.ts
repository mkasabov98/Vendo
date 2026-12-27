// How often Sentry hears about problems (ERROR-LOGGING-PLAN.md 3.4). Railway still gets every line.
// In memory, like the rate limiters: correct for one instance.

export const LIMITS = {
    windowMs: 5 * 60_000, // one event per problem in this time
    // A flood of different problems must not use up the quota. Every kind of event has its own
    // budget, so a flood of one kind can never hide another (e-mails a payment, 500s a stopped job).
    perHour: { money: 60, other: 30 },
};

export interface Admission {
    action: "send" | "drop" | "overflow"; // overflow: this kind's budget just ran out, announce it once
    suppressed: number; // held back since this problem was last sent
}

const HOUR_MS = 60 * 60_000;
const MAX_PROBLEMS = 1000;

export function createThrottle(now: () => number = () => Date.now()) {
    const problems = new Map<string, { sentAt: number; suppressed: number }>();
    const budgets = new Map<string, { since: number; used: number }>(); // kinds are constants in the code

    return function admit(problem: string, kind: string, perHour: number): Admission {
        const at = now();
        const seen = problems.get(problem);
        if (seen && at - seen.sentAt < LIMITS.windowMs) {
            seen.suppressed++;
            return { action: "drop", suppressed: seen.suppressed };
        }

        // Repeats have their own budget, so problems that keep failing cannot hide a new one.
        const name = seen ? `repeat:${kind}` : kind;
        let budget = budgets.get(name);
        if (!budget || at - budget.since >= HOUR_MS) budgets.set(name, (budget = { since: at, used: 0 }));
        budget.used++;
        if (budget.used > perHour) return { action: budget.used === perHour + 1 ? "overflow" : "drop", suppressed: 0 };

        problems.delete(problem); // re-inserted at the end, so the oldest is always first
        if (problems.size >= MAX_PROBLEMS) problems.delete(problems.keys().next().value as string);
        problems.set(problem, { sentAt: at, suppressed: 0 });
        return { action: "send", suppressed: seen?.suppressed ?? 0 };
    };
}
