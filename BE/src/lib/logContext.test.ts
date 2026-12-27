import { EventEmitter } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { addLogContext, getLogContext, runWithLogContext } from "./logContext";

describe("logContext", () => {
    it("is empty outside a request or job", () => {
        expect(getLogContext()).toEqual({});
        expect(() => addLogContext({ userId: 1 })).not.toThrow();
        expect(getLogContext()).toEqual({});
    });

    it("never mixes 500 concurrent requests", async () => {
        const results = await Promise.all(
            Array.from({ length: 500 }, (_, i) =>
                runWithLogContext({ requestId: `r${i}` }, async () => {
                    await sleep(i % 7);
                    addLogContext({ userId: i });
                    await sleep(i % 3);
                    return getLogContext();
                }),
            ),
        );
        results.forEach((context, i) => expect(context).toEqual({ requestId: `r${i}`, userId: i }));
    });

    it("replaces, not inherits, so a job started by a request does not get its id", () => {
        runWithLogContext({ requestId: "A", userId: 1 }, () => {
            runWithLogContext({ job: "outbox" }, () => expect(getLogContext()).toEqual({ job: "outbox" }));
            expect(getLogContext()).toEqual({ requestId: "A", userId: 1 });
        });
    });

    it("does not change the object it was given", () => {
        const initial = { requestId: "A" };
        runWithLogContext(initial, () => addLogContext({ userId: 1 }));
        expect(initial).toEqual({ requestId: "A" });
    });

    it("is not visible to unrelated event handlers", () => {
        const emitter = new EventEmitter();
        let seen = {};
        emitter.on("x", () => (seen = getLogContext()));
        emitter.emit("x");
        expect(seen).toEqual({});
    });
});
