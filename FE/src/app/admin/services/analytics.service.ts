import { HttpClient, HttpResponse } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { environment } from '../../../environments/environment';
import { longRead } from '../../shared/errors/failure';
import { AnalyticsTimeseriesResponse, AnalyticsBreakdown } from '../models/analytics.models';

@Injectable({ providedIn: 'root' })
export class AnalyticsService {
    constructor(private http: HttpClient) {}

    getTimeseries(params: { startDate: string; endDate: string; groupBy: string }): Observable<AnalyticsTimeseriesResponse> {
        return this.http.get<AnalyticsTimeseriesResponse>(`${environment.apiUrl}/admin/analytics/timeseries`, { params });
    }

    getBreakdown(params: { startDate: string; endDate: string }): Observable<AnalyticsBreakdown> {
        return this.http.get<AnalyticsBreakdown>(`${environment.apiUrl}/admin/analytics/breakdown`, { params });
    }

    // The numbers behind every chart as an Excel file, with the full lists (EXCEL-TEMPLATES-PLAN.md Phase 2)
    exportAnalytics(params: { startDate: string; endDate: string; groupBy: string }): Observable<HttpResponse<Blob>> {
        return this.http.get(`${environment.apiUrl}/admin/analytics/export`, { params, responseType: 'blob', observe: 'response', context: longRead() });
    }
}
