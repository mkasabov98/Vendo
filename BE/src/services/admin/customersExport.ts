import ExcelJS from "exceljs";
import { QueryTypes } from "sequelize";
import sequelize from "../../config/database";
import { ColumnDef } from "../../lib/excel/columns";
import { addSheet } from "../../lib/excel/write";
import { CUSTOMER_TOTALS_SQL, CustomersFilter } from "./customersQuery";

// The Excel export of the admin customers list (EXCEL-TEMPLATES-PLAN.md, Phase 3): one row per customer.
// Personal data: the only personal field is the e-mail (Users has no names or phone numbers); addresses
// are left out on purpose. The columns are selected one by one, so password hashes and token versions
// can never end up in the file.

export const MAX_EXPORT_CUSTOMERS = 50_000;
const CHUNK = 1_000;

export interface CustomerRow {
    id: number;
    email: string;
    createdAt: Date;
    orderCount: string | number;
    paidOrderCount: string | number;
    totalSpent: string | number;
    lastOrderDate: Date | null;
    codesHeld: string | number;
}

const averageOrder = (c: CustomerRow) => {
    const orders = Number(c.paidOrderCount);
    return orders ? Math.round((Number(c.totalSpent) * 100) / orders) / 100 : null;
};

export const CUSTOMER_COLUMNS: ColumnDef<CustomerRow>[] = [
    { key: "id", header: "Customer ID", kind: "int", width: 12 },
    { key: "email", header: "Email", kind: "text", width: 32 },
    { key: "createdAt", header: "Joined (UTC)", kind: "date" },
    { key: "orderCount", header: "Orders", kind: "int" },
    { key: "paidOrderCount", header: "Paid orders", kind: "int" },
    { key: "totalSpent", header: "Total spent", kind: "money" },
    { key: "averageOrder", header: "Average order", kind: "money", get: averageOrder },
    { key: "lastOrderDate", header: "Last order (UTC)", kind: "date" },
    { key: "codesHeld", header: "Codes held", kind: "int" },
];

// Same count as the list
export async function countCustomers(filter: CustomersFilter): Promise<number> {
    const [row] = await sequelize.query<{ total: string | number }>(`SELECT COUNT(*) AS total FROM Users u WHERE ${filter.where}`, {
        replacements: filter.replacements,
        type: QueryTypes.SELECT,
    });
    return Number(row?.total ?? 0);
}

// The ids in list order, taken once up front (customers registering meanwhile cannot shift the batches).
// The totals are needed here only because the list can be sorted by them.
export async function matchingCustomerIds(filter: CustomersFilter): Promise<number[]> {
    const rows = await sequelize.query<{ id: number }>(
        `SELECT u.id, ${CUSTOMER_TOTALS_SQL}
           FROM Users u LEFT JOIN Orders o ON o.userId = u.id
          WHERE ${filter.where}
          GROUP BY u.id, u.createdAt
          ORDER BY ${filter.orderBy}`,
        { replacements: filter.replacements, type: QueryTypes.SELECT },
    );
    return rows.map((r) => r.id);
}

// Personal codes the customer can still use: not used (no reserved / consumed redemption) and not expired.
// The same rule as "Active" in the analytics discount-code counters.
const CODES_HELD_SQL = `(SELECT COUNT(*) FROM DiscountCodes dc
          WHERE dc.userId = u.id
            AND (dc.expirationDate IS NULL OR dc.expirationDate >= UTC_TIMESTAMP())
            AND NOT EXISTS (SELECT 1 FROM DiscountRedemptions r WHERE r.discountCodeId = dc.id AND r.status IN ('reserved', 'consumed')))`;

const loadCustomers = (ids: number[]) =>
    sequelize.query<CustomerRow>(
        `SELECT u.id, u.email, u.createdAt, ${CUSTOMER_TOTALS_SQL}, ${CODES_HELD_SQL} AS codesHeld
           FROM Users u LEFT JOIN Orders o ON o.userId = u.id
          WHERE u.id IN (:ids)
          GROUP BY u.id, u.email, u.createdAt`,
        { replacements: { ids }, type: QueryTypes.SELECT },
    );

export async function writeCustomersWorkbook(workbook: ExcelJS.Workbook | ExcelJS.stream.xlsx.WorkbookWriter, ids: number[]): Promise<void> {
    const sheet = addSheet(workbook, "Customers", CUSTOMER_COLUMNS);
    for (let i = 0; i < ids.length; i += CHUNK) {
        const chunk = ids.slice(i, i + CHUNK);
        const byId = new Map((await loadCustomers(chunk)).map((c) => [c.id, c]));
        for (const id of chunk) {
            const customer = byId.get(id);
            if (customer) sheet.add(customer); // missing = deleted during the export
        }
    }
    sheet.done();
}
