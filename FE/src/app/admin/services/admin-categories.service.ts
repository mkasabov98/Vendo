import { HttpClient } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { environment } from '../../../environments/environment';
import { AdminCategory, CategoryAnalyticsResponse, CategoryTopProduct, OptionTemplate, OptionTemplatesPayload, SizeGuideResponse } from '../models/admin-categories.models';
import { SizeGuide } from '../../shared/models/size-guide.models';

@Injectable({ providedIn: 'root' })
export class AdminCategoriesService {
    constructor(private http: HttpClient) {}

    getCategories(): Observable<AdminCategory[]> {
        return this.http.get<AdminCategory[]>(`${environment.apiUrl}/admin/categories`);
    }

    createCategory(categoryName: string): Observable<AdminCategory> {
        return this.http.post<AdminCategory>(`${environment.apiUrl}/admin/categories`, { categoryName });
    }

    setCategoryActive(id: number): Observable<{ message: string }> {
        return this.http.patch<{ message: string }>(`${environment.apiUrl}/admin/categories/${id}/set-active`, {});
    }

    setCategoryInactive(id: number): Observable<{ message: string }> {
        return this.http.patch<{ message: string }>(`${environment.apiUrl}/admin/categories/${id}/set-inactive`, {});
    }

    getCategoriesAnalytics(timeframe: string): Observable<CategoryAnalyticsResponse> {
        return this.http.get<CategoryAnalyticsResponse>(`${environment.apiUrl}/admin/categories/analytics`, { params: { timeframe } });
    }

    getCategoryTopProducts(id: number, timeframe: string): Observable<CategoryTopProduct[]> {
        return this.http.get<CategoryTopProduct[]>(`${environment.apiUrl}/admin/categories/${id}/top-products`, { params: { timeframe } });
    }

    // Category option templates: the whole list is read and replaced at once
    getOptionTemplates(id: number): Observable<{ options: OptionTemplate[] }> {
        return this.http.get<{ options: OptionTemplate[] }>(`${environment.apiUrl}/admin/categories/${id}/option-templates`);
    }

    saveOptionTemplates(id: number, payload: OptionTemplatesPayload): Observable<{ options: OptionTemplate[] }> {
        return this.http.put<{ options: OptionTemplate[] }>(`${environment.apiUrl}/admin/categories/${id}/option-templates`, payload);
    }

    // The category's size guide (null = none; products without their own use it)
    getSizeGuide(id: number): Observable<SizeGuideResponse> {
        return this.http.get<SizeGuideResponse>(`${environment.apiUrl}/admin/categories/${id}/size-guide`);
    }

    saveSizeGuide(id: number, sizeGuide: SizeGuide | null): Observable<SizeGuideResponse> {
        return this.http.put<SizeGuideResponse>(`${environment.apiUrl}/admin/categories/${id}/size-guide`, { sizeGuide });
    }
}
