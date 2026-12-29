import { localIsoDate } from "./local-date";

describe("localIsoDate", () => {
    it("keeps the local calendar date, whatever the time zone", () => {
        expect(localIsoDate(new Date(2026, 0, 1, 0, 0, 0))).toBe("2026-01-01"); // local midnight: toISOString gives 2025-12-31 east of UTC
        expect(localIsoDate(new Date(2026, 11, 31, 23, 59, 59, 999))).toBe("2026-12-31"); // end of day: toISOString gives 2027-01-01 west of UTC
        expect(localIsoDate(new Date(2026, 1, 9))).toBe("2026-02-09");
    });
});
