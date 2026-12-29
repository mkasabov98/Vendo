import { HttpClient, HttpResponse } from "@angular/common/http";
import { Injectable } from "@angular/core";
import { Observable } from "rxjs";
import { environment } from "../../../environments/environment";
import { longRead } from "../../shared/errors/failure";
import { AdminOrderDetail, AdminOrderListItem, AdminOrdersResponse, OrderStatus } from "../models/admin-orders.models";

export interface AdminOrdersParams {
    pageNumber: number;
    itemsPerPage: number;
    status?: string;
    dateFrom?: string;
    dateTo?: string;
    search?: string;
    sortBy?: string;
    sortDir?: "asc" | "desc";
}

@Injectable({ providedIn: "root" })
export class AdminOrdersService {
    constructor(private http: HttpClient) {}

    getOrders(params: AdminOrdersParams): Observable<AdminOrdersResponse> {
        const query = { pageNumber: params.pageNumber, itemsPerPage: params.itemsPerPage, ...this.filterQuery(params) };
        return this.http.get<AdminOrdersResponse>(`${environment.apiUrl}/admin/orders`, { params: query });
    }

    // Every order matching the filters (not just one page) as an Excel file (EXCEL-TEMPLATES-PLAN.md Phase 1)
    exportOrders(params: Omit<AdminOrdersParams, "pageNumber" | "itemsPerPage">): Observable<HttpResponse<Blob>> {
        return this.http.get(`${environment.apiUrl}/admin/orders/export`, {
            params: this.filterQuery(params),
            responseType: "blob",
            observe: "response",
            context: longRead(),
        });
    }

    // The filters and sort order, shared by the list and the export
    private filterQuery(params: Omit<AdminOrdersParams, "pageNumber" | "itemsPerPage">): Record<string, string> {
        const query: Record<string, string> = {};
        if (params.status && params.status !== "all") query["status"] = params.status;
        if (params.dateFrom) query["dateFrom"] = params.dateFrom;
        if (params.dateTo) query["dateTo"] = params.dateTo;
        if (params.search?.trim()) query["search"] = params.search.trim();
        if (params.sortBy) query["sortBy"] = params.sortBy;
        if (params.sortDir) query["sortDir"] = params.sortDir;
        return query;
    }

    getOrderDetail(id: number): Observable<AdminOrderDetail> {
        return this.http.get<AdminOrderDetail>(`${environment.apiUrl}/admin/orders/${id}`);
    }

    updateOrderStatus(id: number, status: OrderStatus): Observable<{ id: number; status: OrderStatus; allowedTransitions: OrderStatus[] }> {
        return this.http.patch<{ id: number; status: OrderStatus; allowedTransitions: OrderStatus[] }>(`${environment.apiUrl}/admin/orders/${id}/status`, { status });
    }
}
