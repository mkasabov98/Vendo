import { HttpClient, HttpResponse } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { environment } from '../../../environments/environment';
import { longRead } from '../../shared/errors/failure';
import { AdminProductDocument, AdminProductsParams, AdminProductsResponse, BulkUpdateResult, ProductSavePayload, ProductsImportSummary, StockImportSummary } from '../models/admin-products.models';
import { ImportResult } from '../models/import.models';

@Injectable({ providedIn: 'root' })
export class AdminProductsService {
    constructor(private http: HttpClient) {}

    getProducts(params: AdminProductsParams): Observable<AdminProductsResponse> {
        return this.http.get<AdminProductsResponse>(`${environment.apiUrl}/admin/products`, { params: { ...params } });
    }

    // Every product matching the filters (not one page), one row per variant, as an Excel file
    // (EXCEL-TEMPLATES-PLAN.md Phase 4). Same filters as getProducts.
    exportProducts(filters: Omit<AdminProductsParams, 'pageNumber' | 'itemsPerPage'>): Observable<HttpResponse<Blob>> {
        return this.http.get(`${environment.apiUrl}/admin/products/export`, { params: { ...filters }, responseType: 'blob', observe: 'response', context: longRead() });
    }

    // The stock sheet (EXCEL-TEMPLATES-PLAN.md Phase 5): the products of the filters, or only `ids` (the selection)
    downloadStockSheet(filters: Omit<AdminProductsParams, 'pageNumber' | 'itemsPerPage'>, ids: number[] = []): Observable<HttpResponse<Blob>> {
        const params: Record<string, string> = ids.length ? { ids: ids.join(','), sortBy: filters.sortBy ?? '', sortDir: filters.sortDir ?? '' } : { ...(filters as Record<string, string>) };
        return this.http.get(`${environment.apiUrl}/admin/products/stock/export`, { params, responseType: 'blob', observe: 'response', context: longRead() });
    }

    // dryRun: the "Check file" step (changes nothing). force: overwrite stock that changed since the export.
    importStockSheet(file: File, dryRun: boolean, force: boolean): Observable<ImportResult<StockImportSummary>> {
        const form = new FormData();
        form.append('file', file, file.name);
        return this.http.post<ImportResult<StockImportSummary>>(`${environment.apiUrl}/admin/products/stock/import`, form, {
            params: { dryRun: String(dryRun), force: String(force) },
        });
    }

    // Products from Excel (EXCEL-TEMPLATES-PLAN.md Phase 7). With a category, its options are suggested.
    productsTemplate(categoryId: number | null): Observable<HttpResponse<Blob>> {
        const params: Record<string, string> = categoryId ? { categoryId: String(categoryId) } : {};
        return this.http.get(`${environment.apiUrl}/admin/products/import/template`, { params, responseType: 'blob', observe: 'response' });
    }

    // dryRun: the "Check file" step (creates nothing)
    importProducts(file: File, options: { dryRun: boolean; createInactive: boolean; skipExisting: boolean }): Observable<ImportResult<ProductsImportSummary>> {
        const form = new FormData();
        form.append('file', file, file.name);
        const params = { dryRun: String(options.dryRun), createInactive: String(options.createInactive), skipExisting: String(options.skipExisting) };
        return this.http.post<ImportResult<ProductsImportSummary>>(`${environment.apiUrl}/admin/products/import`, form, { params });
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
