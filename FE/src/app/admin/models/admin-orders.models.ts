export { OrderStatus, ORDER_STATUS_LABEL, ORDER_STATUS_SEVERITY } from "../../storefront/models/order.models";
import { OrderStatus } from "../../storefront/models/order.models";

// Which status changes are allowed is decided by the backend (ORDER_TRANSITION_RULES) and sent as
// `allowedTransitions`; the UI no longer keeps its own copy of the rules.

export interface OrderStatusHistoryEntry {
    fromStatus: OrderStatus | null;
    toStatus: OrderStatus;
    actorType: "admin" | "customer" | "system";
    actorId: number | null;
    reason: string | null;
    createdAt: string;
}

// What was bought, as it was at checkout (snapshot)
export interface AdminOrderItem {
    productId: number;
    variantId: number;
    variantLabel: string | null; // "Red / M"
    sku: string | null;
    name: string;
    imageUrl: string;
    quantity: number;
    priceAtPurchase: number;
}

export interface AdminOrderListItem {
    id: number;
    userEmail: string;
    status: OrderStatus;
    totalAmount: number;
    itemCount: number;
    shippingCountry: string;
    createdAt: string;
}

export interface AdminOrderDetail {
    id: number;
    userEmail: string;
    status: OrderStatus;
    totalAmount: number;
    discountAmount: number | null;
    discountCode: string | null;
    discountPercentage: number | null;
    shippingAddress: string;
    shippingCity: string;
    shippingCountry: string;
    createdAt: string;
    items: AdminOrderItem[];
    allowedTransitions: OrderStatus[];
    statusHistory: OrderStatusHistoryEntry[];
}

export interface AdminOrdersResponse {
    data: AdminOrderListItem[];
    meta: {
        totalItems: number;
        pageNumber: number;
        itemsPerPage: number;
        totalPages: number;
    };
}
