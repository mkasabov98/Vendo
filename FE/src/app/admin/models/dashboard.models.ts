export interface DashboardStats {
    revenue: number;
    orderCount: number;
    avgOrderValue: number;
    profit: number;
    ordersByStatus: {
        pending: number;
        paid: number;
        shipped: number;
        delivered: number;
        cancelled: number;
    };
    topProducts: {
        productId: number;
        name: string;
        category: string;
        unitsSold: number;
        revenue: number;
        profit: number;
    }[];
    // Low stock per variant (PART2 Phase 4): 0 < stock < 10, lowest first, at most 10
    lowStock: {
        id: number; // product id (the row opens its form)
        variantId: number;
        name: string;
        variantLabel: string | null; // "Red / M"; null for a product without options
        sku: string | null;
        stock: number;
        category: string;
    }[];
    lowStockCount: number; // all low variants
    totalProducts: number;
    totalUsers: number;
}
