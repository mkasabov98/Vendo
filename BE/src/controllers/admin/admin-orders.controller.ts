import { NextFunction, Response } from "express";
import { AuthRequest } from "../../middlewares/authenticate.middleware";
import { QueryTypes } from "sequelize";
import sequelize from "../../config/database";
import { OrderStatuses, allowedTransitions } from "../../enums/order-enums.enum";
import { transitionOrder } from "../../services/orders.service";
import { OrderStatusHistory } from "../../models/orderStatusHistory.model";
import { buildOrdersFilter } from "../../services/admin/ordersQuery";
import { BadRequestError } from "../../errors/AppError";
import { fitsInSql } from "../../validation/query.schemas";
import { countOrders, matchingOrderIds, MAX_EXPORT_ORDERS, ordersFilename, writeOrdersWorkbook } from "../../services/admin/ordersExport";
import { streamWorkbook } from "../../lib/excel/write";
import { logger } from "../../lib/logger";

// GET /app/admin/orders
export const getAdminOrders = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
        const pageNumber = Math.max(0, parseInt(req.query.pageNumber as string, 10) || 0);
        const itemsPerPage = Math.min(100, Math.max(1, parseInt(req.query.itemsPerPage as string, 10) || 20));
        const offset = pageNumber * itemsPerPage;
        if (!fitsInSql(offset)) throw new BadRequestError("Invalid request: pageNumber - is out of range");
        const { where: whereClause, replacements: filterReplacements, orderBy } = buildOrdersFilter(req.query);

        const [rows, countRows] = await Promise.all([
            sequelize.query(
                `SELECT o.id, u.email AS userEmail, o.status,
                        o.totalAmount, COUNT(op.id) AS itemCount,
                        o.shippingCountry, o.createdAt
                 FROM Orders o
                 JOIN Users u ON u.id = o.userId
                 LEFT JOIN OrderProducts op ON op.orderId = o.id
                 WHERE ${whereClause}
                 GROUP BY o.id, u.email, o.status, o.totalAmount, o.shippingCountry, o.createdAt
                 ORDER BY ${orderBy}
                 LIMIT :limit OFFSET :offset`,
                { replacements: { ...filterReplacements, limit: itemsPerPage, offset }, type: QueryTypes.SELECT },
            ) as Promise<any[]>,
            sequelize.query(
                `SELECT COUNT(DISTINCT o.id) AS total
                 FROM Orders o
                 JOIN Users u ON u.id = o.userId
                 WHERE ${whereClause}`,
                { replacements: filterReplacements, type: QueryTypes.SELECT },
            ) as Promise<any[]>,
        ]);

        const totalItems = parseInt((countRows[0] as any)?.total ?? "0", 10);

        const data = (rows as any[]).map((r) => ({
            id: r.id,
            userEmail: r.userEmail,
            status: r.status,
            totalAmount: parseFloat(r.totalAmount) || 0,
            itemCount: parseInt(r.itemCount, 10) || 0,
            shippingCountry: r.shippingCountry,
            createdAt: r.createdAt,
        }));

        res.json({
            data,
            meta: {
                totalItems,
                pageNumber,
                itemsPerPage,
                totalPages: Math.ceil(totalItems / itemsPerPage),
            },
        });
    } catch (error) {
        next(error);
    }
};

// GET /app/admin/orders/:id
export const getAdminOrderDetail = async (req: AuthRequest, res: Response, next: NextFunction) => {
    const orderId = parseInt(req.params.id, 10);
    try {
        if (isNaN(orderId)) throw { status: 400, message: "Invalid order ID" };

        const rows: any[] = await sequelize.query(
            `SELECT o.id, o.status, o.totalAmount, o.discountAmount,
                    o.shippingAddress, o.shippingCity, o.shippingCountry, o.createdAt,
                    u.email AS userEmail,
                    dc.code AS discountCode, dc.discountPercentage,
                    op.id AS lineId, op.productId, op.variantId, op.priceAtPurchase, op.quantity,
                    op.productName, op.variantLabel, op.sku, op.imageUrl
             FROM Orders o
             JOIN Users u ON u.id = o.userId
             LEFT JOIN DiscountCodes dc ON dc.id = o.discountCodeId
             LEFT JOIN OrderProducts op ON op.orderId = o.id
             WHERE o.id = :orderId
             ORDER BY op.id`,
            { replacements: { orderId }, type: QueryTypes.SELECT },
        );

        if (!rows.length) throw { status: 404, message: "Order not found" };

        const first = rows[0];
        const detail = {
            id: first.id,
            userEmail: first.userEmail,
            status: first.status,
            totalAmount: parseFloat(first.totalAmount) || 0,
            discountAmount: first.discountAmount !== null ? parseFloat(first.discountAmount) : null,
            discountCode: first.discountCode ?? null,
            discountPercentage: first.discountPercentage !== null ? parseFloat(first.discountPercentage) : null,
            shippingAddress: first.shippingAddress,
            shippingCity: first.shippingCity,
            shippingCountry: first.shippingCountry,
            createdAt: first.createdAt,
            items: rows
                .filter((r) => r.productId !== null)
                // The snapshot taken at checkout, not today's catalogue
                .map((r) => ({
                    productId: r.productId,
                    variantId: r.variantId,
                    name: r.productName,
                    variantLabel: r.variantLabel,
                    sku: r.sku,
                    imageUrl: r.imageUrl,
                    quantity: r.quantity,
                    priceAtPurchase: parseFloat(r.priceAtPurchase) || 0,
                })),
        };

        const history = await OrderStatusHistory.findAll({
            where: { orderId },
            attributes: ["fromStatus", "toStatus", "actorType", "actorId", "reason", "createdAt"],
            order: [["createdAt", "ASC"], ["id", "ASC"]],
        });

        res.json({
            ...detail,
            // What this admin may change the order to (the frontend no longer keeps its own copy of the rules)
            allowedTransitions: allowedTransitions(detail.status, "admin"),
            statusHistory: history,
        });
    } catch (error) {
        next(error);
    }
};

// PATCH /app/admin/orders/:id/status
export const updateAdminOrderStatus = async (req: AuthRequest, res: Response, next: NextFunction) => {
    // Params/body validated by adminOrderIdParams / updateOrderStatusSchema
    const orderId = Number(req.params.id);
    const newStatus: OrderStatuses = req.body.status;
    try {
        // Rules, row lock (409 when another admin changed it first), restock, refund/email via the
        // outbox and status history: all in transitionOrder (services/orders.service.ts).
        const order = await transitionOrder(orderId, newStatus, { type: "admin", id: req.user.id }, { reason: "changed_by_admin" });
        res.json({ id: order.id, status: order.status, allowedTransitions: allowedTransitions(order.status, "admin") });
    } catch (error) {
        next(error);
    }
};

// GET /app/admin/orders/export — the orders of the list as an Excel file (EXCEL-TEMPLATES-PLAN.md, Phase 1).
// Same filters and sort as GET /app/admin/orders, but every matching order, not one page.
export const exportAdminOrders = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
        const filter = buildOrdersFilter(req.query);
        const total = await countOrders(filter);
        if (total > MAX_EXPORT_ORDERS) {
            throw new BadRequestError(`Too many orders to export (${total}). Narrow the filters to ${MAX_EXPORT_ORDERS.toLocaleString("en-US")} or fewer.`, { code: "EXPORT_TOO_LARGE", total });
        }
        const ids = await matchingOrderIds(filter);
        await streamWorkbook(res, ordersFilename(req.query), (workbook) => writeOrdersWorkbook(workbook, ids));
        logger.info({ event: "excel.export", kind: "orders", rows: ids.length }, "Orders exported");
    } catch (error) {
        next(error);
    }
};
