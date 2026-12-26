import { Component, OnDestroy, OnInit } from "@angular/core";
import { AsyncPipe } from "@angular/common";
import { NavigationEnd, Router, RouterOutlet } from "@angular/router";
import { Subject, filter, takeUntil } from "rxjs";
import { NavigationBarComponent } from "../navigation-bar/navigation-bar.component";
import { PromoBannerComponent } from "../promo-banner/promo-banner.component";
import { BannerService } from "../services/banner.service";

@Component({
    selector: "app-layout",
    imports: [RouterOutlet, NavigationBarComponent, PromoBannerComponent, AsyncPipe],
    templateUrl: "./layout.component.html",
    styleUrl: "./layout.component.scss",
    standalone: true,
})
export class LayoutComponent implements OnInit, OnDestroy {
    // The home page shows the banner as a hero; every other storefront page gets the slim bar
    isHome = true;
    private destroy$ = new Subject<void>();

    constructor(
        public bannerService: BannerService,
        private router: Router,
    ) {}

    ngOnInit(): void {
        this.bannerService.load();
        this.updateIsHome(this.router.url);
        this.router.events
            .pipe(
                filter((e): e is NavigationEnd => e instanceof NavigationEnd),
                takeUntil(this.destroy$),
            )
            .subscribe((e) => this.updateIsHome(e.urlAfterRedirects));
    }

    ngOnDestroy(): void {
        this.destroy$.next();
        this.destroy$.complete();
    }

    private updateIsHome(url: string) {
        this.isHome = url.split("?")[0].replace(/\/$/, "") === "/vendo";
    }
}
