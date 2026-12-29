import { HttpClient, HttpResponse } from "@angular/common/http";
import { inject, Injectable } from "@angular/core";
import { Observable } from "rxjs";
import { environment } from "../../../environments/environment";
import { longRead } from "../../shared/errors/failure";
import { AuthService } from "../../auth/services/auth.service";
import { AdminCustomersParams, AdminCustomersResponse, AdminUser, CustomerOrder } from "../models/admin-users.models";

export type CustomerFilters = Omit<AdminCustomersParams, "pageNumber" | "itemsPerPage">;

@Injectable({ providedIn: "root" })
export class AdminUsersService {
    private authService = inject(AuthService);

    constructor(private http: HttpClient) {}

    getCustomers(params: AdminCustomersParams): Observable<AdminCustomersResponse> {
        const query = { pageNumber: params.pageNumber, itemsPerPage: params.itemsPerPage, ...this.customerFilterQuery(params) };
        return this.http.get<AdminCustomersResponse>(`${environment.apiUrl}/admin/users/customers`, { params: query });
    }

    // Every customer matching the search (not one page) as an Excel file (EXCEL-TEMPLATES-PLAN.md Phase 3)
    exportCustomers(params: CustomerFilters): Observable<HttpResponse<Blob>> {
        return this.http.get(`${environment.apiUrl}/admin/users/customers/export`, {
            params: this.customerFilterQuery(params),
            responseType: "blob",
            observe: "response",
            context: longRead(),
        });
    }

    // The search and sort order, shared by the list and the export
    private customerFilterQuery(params: CustomerFilters): Record<string, string> {
        const query: Record<string, string> = {};
        if (params.search?.trim()) query["search"] = params.search.trim();
        if (params.sortBy) query["sortBy"] = params.sortBy;
        if (params.sortDir) query["sortDir"] = params.sortDir;
        return query;
    }

    getAdmins(): Observable<AdminUser[]> {
        return this.http.get<AdminUser[]>(`${environment.apiUrl}/admin/users/admins`);
    }

    createAdmin(email: string, password: string): Observable<AdminUser> {
        return this.http.post<AdminUser>(`${environment.apiUrl}/admin/register`, { email, password });
    }

    getCustomerOrders(customerId: number): Observable<CustomerOrder[]> {
        return this.http.get<CustomerOrder[]>(`${environment.apiUrl}/admin/users/customers/${customerId}/orders`);
    }

    // Same endpoint as the storefront: delegate so the fresh token returned by the server is stored
    // (the old one is revoked by the password change).
    changePassword(currentPassword: string, newPassword: string): Observable<{ message: string; token?: string }> {
        return this.authService.changePassword(currentPassword, newPassword);
    }
}
