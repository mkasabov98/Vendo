import { HttpClient } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { environment } from '../../../environments/environment';
import { AdminProductDocument, AdminProductsParams, AdminProductsResponse, BulkUpdateResult, ProductSavePayload } from '../models/admin-products.models';

@Injectable({ providedIn: 'root' })
export class AdminProductsService {
    constructor(private http: HttpClient) {}

    getProducts(params: AdminProductsParams): Observable<AdminProductsResponse> {
        return this.http.get<AdminProductsResponse>(`${environment.apiUrl}/admin/products`, { params: { ...params } });
    }

    // The product with its options and variants, for the edit form
    getProduct(id: number): Observable<AdminProductDocument> {
        return this.http.get<AdminProductDocument>(`${environment.apiUrl}/admin/products/${id}`);
    }

    getCartCount(id: number): Observable<{ cartCount: number; byVariant: Record<number, number> }> {
        return this.http.get<{ cartCount: number; byVariant: Record<number, number> }>(`${environment.apiUrl}/admin/products/${id}/cart-count`);
    }

    createProduct(body: ProductSavePayload): Observable<AdminProductDocument> {
        return this.http.post<AdminProductDocument>(`${environment.apiUrl}/admin/products/create`, body);
    }

    updateProduct(id: number, body: ProductSavePayload): Observable<AdminProductDocument> {
        return this.http.patch<AdminProductDocument>(`${environment.apiUrl}/admin/products/update/${id}`, body);
    }

    deactivateProduct(id: number): Observable<{ message: string }> {
        return this.http.delete<{ message: string }>(`${environment.apiUrl}/admin/products/delete/${id}`);
    }

    bulkUpdateProducts(ids: number[], update: Record<string, unknown>): Observable<BulkUpdateResult> {
        return this.http.patch<BulkUpdateResult>(`${environment.apiUrl}/admin/products/bulk-update`, { ids, update });
    }
}
