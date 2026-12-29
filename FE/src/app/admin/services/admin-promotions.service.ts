import { HttpClient, HttpResponse } from "@angular/common/http";
import { Injectable } from "@angular/core";
import { Observable } from "rxjs";
import { environment } from "../../../environments/environment";
import { longRead } from "../../shared/errors/failure";
import { ImportResult } from "../models/import.models";
import {
    AdminPromotion,
    AdminPromotionsParams,
    AdminPromotionsResponse,
    CodesImportSummary,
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

    // ── Excel (EXCEL-TEMPLATES-PLAN.md Phase 6) ─────────────────────────────────────────────────
    // The codes as the code table filters them, or issuedSince = the codes an import just issued
    exportCodes(id: number, filters: { search?: string; status?: string; issuedSince?: string }): Observable<HttpResponse<Blob>> {
        const params: Record<string, string> = {};
        for (const [k, v] of Object.entries(filters)) if (v && v !== "all") params[k] = v;
        return this.http.get(`${this.base}/${id}/codes/export`, { params, responseType: "blob", observe: "response", context: longRead() });
    }

    codesTemplate(id: number): Observable<HttpResponse<Blob>> {
        return this.http.get(`${this.base}/${id}/codes/template`, { responseType: "blob", observe: "response" });
    }

    // dryRun: the "Check file" step (issues nothing)
    importCodes(id: number, file: File, dryRun: boolean): Observable<ImportResult<CodesImportSummary>> {
        const form = new FormData();
        form.append("file", file, file.name);
        return this.http.post<ImportResult<CodesImportSummary>>(`${this.base}/${id}/codes/import`, form, { params: { dryRun: String(dryRun) } });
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
