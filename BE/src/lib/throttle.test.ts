import { describe, expect, it } from "vitest";
import { createThrottle, LIMITS } from "./throttle";

function setup() {
    let now = 1_000_000;
    const admit = createThrottle(() => now);
    return { admit, wait: (ms: number) => (now += ms) };
}

describe("throttle", () => {
    it("sends one of 300 equal problems, and later says how many were held back", () => {
        const { admit, wait } = setup();
        const results = Array.from({ length: 300 }, () => admit("db down", "other", LIMITS.perHour.other).action);
        expect(results.filter((action) => action === "send")).toHaveLength(1);
        wait(LIMITS.windowMs);
        expect(admit("db down", "other", LIMITS.perHour.other)).toEqual({ action: "send", suppressed: 299 });
    });

    it("keeps different problems apart", () => {
        const { admit } = setup();
        expect(admit("a", "other", LIMITS.perHour.other).action).toBe("send");
        expect(admit("b", "other", LIMITS.perHour.other).action).toBe("send");
    });

    it("caps a flood of different problems, announcing it once", () => {
        const { admit } = setup();
        const results = Array.from({ length: 500 }, (_, i) => admit(`p${i}`, "other", LIMITS.perHour.other).action);
        expect(results.filter((action) => action === "send")).toHaveLength(LIMITS.perHour.other);
        expect(results.filter((action) => action === "overflow")).toHaveLength(1);
    });

    it("a flood cannot hide a payment alert", () => {
        const { admit } = setup();
        for (let i = 0; i < 500; i++) admit(`p${i}`, "other", LIMITS.perHour.other);
        expect(admit("pi_1", "money", LIMITS.perHour.money).action).toBe("send");
    });

    it("starts again after an hour", () => {
        const { admit, wait } = setup();
        for (let i = 0; i < 100; i++) admit(`p${i}`, "other", LIMITS.perHour.other);
        wait(60 * 60_000);
        expect(admit("new", "other", LIMITS.perHour.other).action).toBe("send");
    });
});
