export enum OrderStatuses {
    Pending,
    Paid,
    Shipped,
    Delivered,
    Cancelled,
}

export type OrderActorType = "admin" | "customer" | "system";

// The order state machine: from -> to -> who may make that change.
// Every status change goes through services/orders.service.ts transitionOrder(), which enforces it.
//   system   = Stripe webhook / reconciliation job
//   customer = the order's owner (own orders only)
// Delivered and Cancelled are final.
export const ORDER_TRANSITION_RULES: Partial<Record<OrderStatuses, Partial<Record<OrderStatuses, OrderActorType[]>>>> = {
    [OrderStatuses.Pending]: {
        [OrderStatuses.Paid]: ["system"],
        [OrderStatuses.Cancelled]: ["customer", "system"],
    },
    [OrderStatuses.Paid]: {
        [OrderStatuses.Shipped]: ["admin"],
        [OrderStatuses.Cancelled]: ["admin"],
    },
    [OrderStatuses.Shipped]: {
        [OrderStatuses.Delivered]: ["admin"],
        [OrderStatuses.Cancelled]: ["admin"],
    },
};

export function canTransition(from: OrderStatuses, to: OrderStatuses, actor: OrderActorType): boolean {
    return ORDER_TRANSITION_RULES[from]?.[to]?.includes(actor) ?? false;
}

// Statuses the given actor may move an order to from its current status (sent to the admin UI).
export function allowedTransitions(from: OrderStatuses, actor: OrderActorType): OrderStatuses[] {
    const targets = ORDER_TRANSITION_RULES[from] ?? {};
    return (Object.keys(targets).map(Number) as OrderStatuses[]).filter((to) => targets[to]?.includes(actor));
}
