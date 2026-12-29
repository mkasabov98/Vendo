import { describe, expect, it } from "vitest";
import { buildCustomersFilter, CUSTOMER_TOTALS_SQL } from "./customersQuery";

describe("buildCustomersFilter", () => {
    it("without filters: customers only, newest first, id as tie-breaker", () => {
        expect(buildCustomersFilter({})).toEqual({ where: "u.role = :userRole", replacements: { userRole: 0 }, orderBy: "u.createdAt DESC, u.id DESC" });
    });

    it("searches the e-mail", () => {
        const f = buildCustomersFilter({ search: "  bob@ " });
        expect(f.where).toBe("u.role = :userRole AND u.email LIKE :search");
        expect(f.replacements.search).toBe("%bob@%");
        expect(buildCustomersFilter({ search: ["a", "b"] }).where).toBe("u.role = :userRole"); // repeated: ignored, no crash
    });

    it("sorts by whitelisted columns only", () => {
        expect(buildCustomersFilter({ sortBy: "spent", sortDir: "asc" }).orderBy).toBe("totalSpent ASC, u.id ASC");
        expect(buildCustomersFilter({ sortBy: "orders" }).orderBy).toBe("orderCount DESC, u.id DESC");
        expect(buildCustomersFilter({ sortBy: "u.password" }).orderBy).toBe("u.createdAt DESC, u.id DESC");
    });
});

describe("CUSTOMER_TOTALS_SQL", () => {
    it("counts money only from paid, shipped and delivered orders (D10), but every order in orderCount", () => {
        expect(CUSTOMER_TOTALS_SQL).toContain("COUNT(DISTINCT o.id) AS orderCount");
        expect(CUSTOMER_TOTALS_SQL).toContain("SUM(CASE WHEN o.status IN (1, 2, 3) THEN o.totalAmount END)");
        expect(CUSTOMER_TOTALS_SQL).toContain("COUNT(DISTINCT CASE WHEN o.status IN (1, 2, 3) THEN o.id END) AS paidOrderCount");
    });
});
