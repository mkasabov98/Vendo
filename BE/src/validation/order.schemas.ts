import { z } from "zod";
import { idParams } from "./common.schemas";
import { OrderStatuses } from "../enums/order-enums.enum";

// PATCH /app/admin/orders/:id/status
export const updateOrderStatusSchema = z.strictObject({
    status: z.enum(OrderStatuses),
});

export const adminOrderIdParams = idParams("id");
export const customerIdParams = idParams("id");
export const orderIdParams = idParams("orderId");
