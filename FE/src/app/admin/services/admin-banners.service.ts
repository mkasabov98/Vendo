import { HttpClient } from "@angular/common/http";
import { Injectable } from "@angular/core";
import { Observable } from "rxjs";
import { environment } from "../../../environments/environment";
import { AdminBanner, BannerInput, BannerPreview } from "../models/admin-banners.models";
import { quietly } from "../../shared/errors/failure";

@Injectable({ providedIn: "root" })
export class AdminBannersService {
    private readonly base = `${environment.apiUrl}/admin/banners`;

    constructor(private http: HttpClient) {}

    list(): Observable<AdminBanner[]> {
        return this.http.get<AdminBanner[]>(this.base);
    }

    create(body: BannerInput): Observable<AdminBanner> {
        return this.http.post<AdminBanner>(this.base, body);
    }

    update(id: number, body: Partial<BannerInput>): Observable<AdminBanner> {
        return this.http.patch<AdminBanner>(`${this.base}/${id}`, body);
    }

    delete(id: number): Observable<void> {
        return this.http.delete<void>(`${this.base}/${id}`);
    }

    // What the storefront would show for unsaved form values (+ the errors saving would report)
    preview(body: Partial<BannerInput>): Observable<BannerPreview> {
        return this.http.post<BannerPreview>(`${this.base}/preview`, body, { context: quietly() });
    }
}
