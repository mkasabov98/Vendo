import { HttpClient } from "@angular/common/http";
import { Injectable } from "@angular/core";
import { BehaviorSubject, catchError, map, of } from "rxjs";
import { environment } from "../../../environments/environment";
import { PublicBanner } from "../models/banner.models";
import { quietly } from "../../shared/errors/failure";

// Loads the current campaign banner once per page load (the hero and the slim bar share it) and
// remembers which banner version the customer closed.
@Injectable({ providedIn: "root" })
export class BannerService {
    private static readonly DISMISSED_KEY = "vendo.bannerDismissed";
    private loaded = false;
    readonly banner$ = new BehaviorSubject<PublicBanner | null>(null);

    constructor(private http: HttpClient) {}

    load(force = false): void {
        if (this.loaded && !force) return;
        this.loaded = true;
        this.http
            .get<{ banner: PublicBanner | null }>(`${environment.apiUrl}/banners/current`, { context: quietly() })
            .pipe(
                map((r) => r.banner),
                catchError(() => of(null)), // no banner is better than a broken page
            )
            .subscribe((b) => this.banner$.next(b && !this.isDismissed(b) ? b : null));
    }

    // Countdown reached zero: the promotion ended, so look again (another banner may be next)
    expired(): void {
        this.banner$.next(null);
        setTimeout(() => this.load(true), 1500);
    }

    dismiss(b: PublicBanner): void {
        localStorage.setItem(BannerService.DISMISSED_KEY, `${b.id}:${b.version}`);
        this.banner$.next(null);
    }

    private isDismissed(b: PublicBanner): boolean {
        return localStorage.getItem(BannerService.DISMISSED_KEY) === `${b.id}:${b.version}`;
    }
}
