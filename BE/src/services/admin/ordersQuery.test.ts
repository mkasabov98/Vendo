import { describe, expect, it } from "vitest";
import { buildOrdersFilter } from "./ordersQuery";
import { ordersFilename } from "./ordersExport";

describe("buildOrdersFilter", () => {
    it("without filters: every order, newest first", () => {
        expect(buildOrdersFilter({})).toEqual({ where: "1=1", replacements: {}, orderBy: "o.createdAt DESC, o.id DESC" });
    });

    it("status, date range and search", () => {
        const f = buildOrdersFilter({ status: "2", dateFrom: "2026-01-01", dateTo: "2026-12-31", search: "  bob@ " });
        expect(f.where).toBe("1=1 AND o.status = :status AND DATE(o.createdAt) >= DATE(:dateFrom) AND DATE(o.createdAt) <= DATE(:dateTo) AND (CAST(o.id AS CHAR) LIKE :search OR u.email LIKE :search)");
        expect(f.replacements).toEqual({ status: 2, dateFrom: "2026-01-01", dateTo: "2026-12-31", search: "%bob@%" });
    });

    it("ignores status 'all', an unknown status and an empty search", () => {
        expect(buildOrdersFilter({ status: "all", search: "  " }).where).toBe("1=1");
        expect(buildOrdersFilter({ status: "paid" }).where).toBe("1=1");
    });

    it("sorts by whitelisted columns only, with the id as tie-breaker", () => {
        expect(buildOrdersFilter({ sortBy: "totalAmount", sortDir: "asc" }).orderBy).toBe("o.totalAmount ASC, o.id ASC");
        expect(buildOrdersFilter({ sortBy: "u.password; DROP TABLE Orders", sortDir: "sideways" }).orderBy).toBe("o.createdAt DESC, o.id DESC");
        expect(buildOrdersFilter({ sortBy: "constructor" }).orderBy).toBe("o.createdAt DESC, o.id DESC");
    });

    it("rejects badly formatted dates with 400", () => {
        expect(() => buildOrdersFilter({ dateFrom: "01/02/2026" })).toThrow(expect.objectContaining({ status: 400, message: "Invalid dateFrom format (expected YYYY-MM-DD)" }));
        expect(() => buildOrdersFilter({ dateTo: "2026-1-1" })).toThrow(expect.objectContaining({ status: 400 }));
    });

    it("ignores repeated parameters (arrays) instead of crashing", () => {
        expect(buildOrdersFilter({ status: ["1", "2"], search: ["a", "b"] }).where).toBe("1=1");
    });
});

describe("ordersFilename", () => {
    const today = new Date("2026-12-29T10:00:00Z");
    it("names the file after the date range, or today", () => {
        expect(ordersFilename({ dateFrom: "2026-01-01", dateTo: "2026-06-30" }, today)).toBe("orders_2026-01-01_2026-06-30.xlsx");
        expect(ordersFilename({ dateFrom: "2026-01-01" }, today)).toBe("orders_2026-01-01_2026-12-29.xlsx");
        expect(ordersFilename({ dateTo: "2026-06-30" }, today)).toBe("orders_start_2026-06-30.xlsx");
        expect(ordersFilename({}, today)).toBe("orders_2026-12-29.xlsx");
    });
});
