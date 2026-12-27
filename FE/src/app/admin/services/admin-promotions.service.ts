import { HttpClient } from "@angular/common/http";
import { Injectable } from "@angular/core";
import { Observable } from "rxjs";
import { environment } from "../../../environments/environment";
import {
    AdminPromotion,
    AdminPromotionsParams,
    AdminPromotionsResponse,
    IssueCodesResponse,
    MarginImpact,
    PromotionCodesResponse,
    PromotionInput,
    PromotionSaveResponse,
    PromotionStats,
} from "../models/admin-promotions.models";
import { quietly } from "../../shared/errors/failure";

@Injectable({ providedIn: "root" })
export class AdminPromotionsService {
    private readonly base = `${environment.apiUrl}/admin/promotions`;

    constructor(private http: HttpClient) {}

    list(params: AdminPromotionsParams): Observable<AdminPromotionsResponse> {
        const query: Record<string, string | number> = {};
        for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") query[k] = v as string | number;
        return this.http.get<AdminPromotionsResponse>(this.base, { params: query });
    }

    get(id: number): Observable<AdminPromotion> {
        return this.http.get<AdminPromotion>(`${this.base}/${id}`);
    }

    create(body: PromotionInput): Observable<PromotionSaveResponse> {
        return this.http.post<PromotionSaveResponse>(this.base, body);
    }

    update(id: number, body: Partial<PromotionInput>): Observable<PromotionSaveResponse> {
        return this.http.patch<PromotionSaveResponse>(`${this.base}/${id}`, body);
    }

    action(id: number, action: "publish" | "pause" | "resume" | "archive" | "duplicate"): Observable<AdminPromotion> {
        return this.http.post<AdminPromotion>(`${this.base}/${id}/${action}`, {});
    }

    delete(id: number): Observable<void> {
        return this.http.delete<void>(`${this.base}/${id}`);
    }

    codes(id: number, params: { search?: string; status?: string; pageNumber?: number; itemsPerPage?: number }): Observable<PromotionCodesResponse> {
        const query: Record<string, string | number> = {};
        for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "" && v !== "all") query[k] = v as string | number;
        return this.http.get<PromotionCodesResponse>(`${this.base}/${id}/codes`, { params: query });
    }

    issueCodes(id: number, userIds: number[]): Observable<IssueCodesResponse> {
        return this.http.post<IssueCodesResponse>(`${this.base}/${id}/codes`, { userIds });
    }

    stats(id: number, range?: { from?: string; to?: string }): Observable<PromotionStats> {
        const query: Record<string, string> = {};
        if (range?.from) query["from"] = range.from;
        if (range?.to) query["to"] = range.to;
        return this.http.get<PromotionStats>(`${this.base}/${id}/stats`, { params: query });
    }

    marginImpact(terms: Pick<PromotionInput, "discountType" | "percentOff" | "amountOff" | "maxDiscount" | "minSubtotal">): Observable<MarginImpact> {
        return this.http.post<MarginImpact>(`${this.base}/margin-impact`, terms, { context: quietly() });
    }
}
