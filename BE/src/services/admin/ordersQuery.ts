import { lookup } from "../../lib/lookup";

// The filters and sort order of the admin orders list (GET /app/admin/orders), shared with the Excel
// export (GET /app/admin/orders/export) so the file always holds exactly what the list shows.
// The SQL is for `FROM Orders o JOIN Users u ON u.id = o.userId`.

export interface OrdersFilterQuery {
    status?: unknown;
    dateFrom?: unknown;
    dateTo?: unknown;
    search?: unknown;
    sortBy?: unknown;
    sortDir?: unknown;
}

export interface OrdersFilter {
    where: string;
    replacements: Record<string, string | number>;
    orderBy: string; // e.g. "o.createdAt DESC, o.id DESC"
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const SORT_COLUMNS: Record<string, string> = {
    createdAt: "o.createdAt",
    totalAmount: "o.totalAmount",
    status: "o.status",
};

// Throws a 400 for a badly formatted date. Unknown statuses and sort columns are ignored (as before).
export function buildOrdersFilter(query: OrdersFilterQuery): OrdersFilter {
    const status = typeof query.status === "string" ? query.status : undefined;
    const dateFrom = typeof query.dateFrom === "string" ? query.dateFrom : undefined;
    const dateTo = typeof query.dateTo === "string" ? query.dateTo : undefined;
    const search = typeof query.search === "string" ? query.search.trim() : "";

    if (dateFrom && !ISO_DATE.test(dateFrom)) throw { status: 400, message: "Invalid dateFrom format (expected YYYY-MM-DD)" };
    if (dateTo && !ISO_DATE.test(dateTo)) throw { status: 400, message: "Invalid dateTo format (expected YYYY-MM-DD)" };

    const conditions: string[] = ["1=1"];
    const replacements: Record<string, string | number> = {};

    if (status !== undefined && status !== "all") {
        const statusNum = parseInt(status, 10);
        if (!isNaN(statusNum)) {
            conditions.push("o.status = :status");
            replacements.status = statusNum;
        }
    }
    if (dateFrom) {
        conditions.push("DATE(o.createdAt) >= DATE(:dateFrom)");
        replacements.dateFrom = dateFrom;
    }
    if (dateTo) {
        conditions.push("DATE(o.createdAt) <= DATE(:dateTo)");
        replacements.dateTo = dateTo;
    }
    if (search) {
        conditions.push("(CAST(o.id AS CHAR) LIKE :search OR u.email LIKE :search)");
        replacements.search = `%${search}%`;
    }

    const sortColumn = lookup(SORT_COLUMNS, query.sortBy) ?? "o.createdAt";
    const sortDir = query.sortDir === "asc" ? "ASC" : "DESC";
    // o.id breaks ties, so the order is the same on every page and in the export
    return { where: conditions.join(" AND "), replacements, orderBy: `${sortColumn} ${sortDir}, o.id ${sortDir}` };
}
