import { OrderStatuses } from "../../enums/order-enums.enum";
import { UserRoles } from "../../enums/user-enums.enum";
import { lookup } from "../../lib/lookup";

// The filters, sort order and per-customer numbers of the admin customers list
// (GET /app/admin/users/customers), shared with the Excel export (EXCEL-TEMPLATES-PLAN.md, Phase 3)
// so the file holds exactly what the list shows.
// The SQL is for `FROM Users u LEFT JOIN Orders o ON o.userId = u.id ... GROUP BY u.id`.

// Orders that were paid for: paid, shipped, delivered. Pending (not paid yet) and cancelled (refunded)
// orders are not money spent (decision D10). Same rule as the Analytics revenue.
const PAID = [OrderStatuses.Paid, OrderStatuses.Shipped, OrderStatuses.Delivered].join(", ");

// Per customer. orderCount counts every order (as the list always did); the money only paid ones.
export const CUSTOMER_TOTALS_SQL = `COUNT(DISTINCT o.id) AS orderCount,
        COUNT(DISTINCT CASE WHEN o.status IN (${PAID}) THEN o.id END) AS paidOrderCount,
        COALESCE(ROUND(SUM(CASE WHEN o.status IN (${PAID}) THEN o.totalAmount END), 2), 0) AS totalSpent,
        MAX(o.createdAt) AS lastOrderDate`;

export interface CustomersFilterQuery {
    search?: unknown;
    sortBy?: unknown;
    sortDir?: unknown;
}

export interface CustomersFilter {
    where: string;
    replacements: Record<string, string | number>;
    orderBy: string; // uses the aliases of CUSTOMER_TOTALS_SQL
}

const SORT_COLUMNS: Record<string, string> = {
    joined: "u.createdAt",
    orders: "orderCount",
    spent: "totalSpent",
};

export function buildCustomersFilter(query: CustomersFilterQuery): CustomersFilter {
    const search = typeof query.search === "string" ? query.search.trim() : "";
    const conditions: string[] = ["u.role = :userRole"];
    const replacements: Record<string, string | number> = { userRole: UserRoles.User };
    if (search) {
        conditions.push("u.email LIKE :search");
        replacements.search = `%${search}%`;
    }
    const sortColumn = lookup(SORT_COLUMNS, query.sortBy) ?? "u.createdAt";
    const sortDir = query.sortDir === "asc" ? "ASC" : "DESC";
    // u.id breaks ties (many customers have 0 orders), so pages and the export keep one order
    return { where: conditions.join(" AND "), replacements, orderBy: `${sortColumn} ${sortDir}, u.id ${sortDir}` };
}
