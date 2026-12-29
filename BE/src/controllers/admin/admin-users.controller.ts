import { NextFunction, Response } from "express";
import { AuthRequest } from "../../middlewares/authenticate.middleware";
import { User } from "../../models/user.model";
import { UserRoles } from "../../enums/user-enums.enum";
import { QueryTypes } from "sequelize";
import sequelize from "../../config/database";
import { BadRequestError, ConflictError } from "../../errors/AppError";
import { countCustomers, matchingCustomerIds, MAX_EXPORT_CUSTOMERS, writeCustomersWorkbook } from "../../services/admin/customersExport";
import { datedFilename, streamWorkbook } from "../../lib/excel/write";
import { logger } from "../../lib/logger";
import { buildCustomersFilter, CUSTOMER_TOTALS_SQL } from "../../services/admin/customersQuery";

// POST /app/admin/register
export const registerAdmin = async (req: AuthRequest, res: Response, next: NextFunction) => {
    // Email format and password rules are enforced by registerSchema (routes/admin/index.ts)
    const body: { email: string; password: string } = { email: req.body.email, password: req.body.password };
    try {
        const existingUser = await User.findOne({ where: { email: body.email } });
        if (existingUser) throw new ConflictError("There is a user associated with that email");

        const newAdmin = await User.create({ ...body, role: UserRoles.Admin });
        res.status(201).json(newAdmin); // User.toJSON() omits the password hash
    } catch (error) {
        next(error);
    }
};

// GET /app/admin/users/customers
export const getAdminCustomers = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
        const pageNumber = Math.max(0, parseInt(req.query.pageNumber as string, 10) || 0);
        const itemsPerPage = Math.min(100, Math.max(1, parseInt(req.query.itemsPerPage as string, 10) || 20));
        const offset = pageNumber * itemsPerPage;
        const { where: whereClause, replacements, orderBy } = buildCustomersFilter(req.query);

        const [rows, countRows] = await Promise.all([
            sequelize.query(
                `SELECT u.id, u.email, u.createdAt,
                        ${CUSTOMER_TOTALS_SQL}
                 FROM Users u
                 LEFT JOIN Orders o ON o.userId = u.id
                 WHERE ${whereClause}
                 GROUP BY u.id, u.email, u.createdAt
                 ORDER BY ${orderBy}
                 LIMIT :limit OFFSET :offset`,
                { replacements: { ...replacements, limit: itemsPerPage, offset }, type: QueryTypes.SELECT },
            ) as Promise<any[]>,
            sequelize.query(
                `SELECT COUNT(*) AS total FROM Users u WHERE ${whereClause}`,
                { replacements, type: QueryTypes.SELECT },
            ) as Promise<any[]>,
        ]);

        const totalItems = parseInt((countRows[0] as any)?.total ?? "0", 10);

        const data = (rows as any[]).map((r) => ({
            id: r.id,
            email: r.email,
            createdAt: r.createdAt,
            orderCount: parseInt(r.orderCount, 10) || 0,
            totalSpent: parseFloat(r.totalSpent) || 0,
            lastOrderDate: r.lastOrderDate ?? null,
        }));

        res.json({
            data,
            meta: { totalItems, pageNumber, itemsPerPage, totalPages: Math.ceil(totalItems / itemsPerPage) },
        });
    } catch (error) {
        next(error);
    }
};

// GET /app/admin/users/customers/:id/orders
export const getCustomerOrders = async (req: AuthRequest, res: Response, next: NextFunction) => {
    const customerId = parseInt(req.params.id, 10);
    try {
        if (isNaN(customerId)) throw { status: 400, message: "Invalid customer ID" };

        const rows: any[] = await sequelize.query(
            `SELECT o.id, o.status, o.totalAmount, o.createdAt,
                    COUNT(op.id) AS itemCount
             FROM Orders o
             LEFT JOIN OrderProducts op ON op.orderId = o.id
             WHERE o.userId = :customerId
             GROUP BY o.id, o.status, o.totalAmount, o.createdAt
             ORDER BY o.createdAt DESC
             LIMIT 5`,
            { replacements: { customerId }, type: QueryTypes.SELECT },
        );

        res.json(
            rows.map((r) => ({
                id: r.id,
                status: r.status,
                totalAmount: parseFloat(r.totalAmount) || 0,
                itemCount: parseInt(r.itemCount, 10) || 0,
                createdAt: r.createdAt,
            })),
        );
    } catch (error) {
        next(error);
    }
};

// GET /app/admin/users/admins
export const getAdminAdmins = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
        const admins = await User.findAll({
            where: { role: UserRoles.Admin },
            attributes: ["id", "email", "createdAt"],
            order: [["createdAt", "DESC"]],
        });

        res.json(admins.map((a) => ({ id: a.id, email: a.email, createdAt: a.createdAt })));
    } catch (error) {
        next(error);
    }
};

// GET /app/admin/users/customers/export — the customers of the list as an Excel file
// (EXCEL-TEMPLATES-PLAN.md, Phase 3). Same search and sort as the list, every matching customer.
// Holds personal data (e-mails): the download is logged (who, how many; never the search, which can be an e-mail).
export const exportAdminCustomers = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
        const filter = buildCustomersFilter(req.query);
        const total = await countCustomers(filter);
        if (total > MAX_EXPORT_CUSTOMERS) {
            throw new BadRequestError(`Too many customers to export (${total}). Narrow the search to ${MAX_EXPORT_CUSTOMERS.toLocaleString("en-US")} or fewer.`, { code: "EXPORT_TOO_LARGE", total });
        }
        const ids = await matchingCustomerIds(filter);
        await streamWorkbook(res, datedFilename("customers"), (workbook) => writeCustomersWorkbook(workbook, ids));
        logger.info({ event: "excel.export", kind: "customers", rows: ids.length }, "Customers exported (personal data)");
    } catch (error) {
        next(error);
    }
};
