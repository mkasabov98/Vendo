import { Component, ElementRef, HostListener, OnDestroy, OnInit, ViewChild, signal } from "@angular/core";
import { NgTemplateOutlet } from "@angular/common";
import { catchError, distinctUntilChanged, map, of, Subject, switchMap, takeUntil } from "rxjs";
import { DrawerModule } from "primeng/drawer";
import { ProductsService } from "../services/products.service";
import { filtersSubject, optionFilter, optionFilterValue, optionSelection, sortByOptions } from "../models/products.models";

const SORT = "__sort"; // the panel of the Sort button

// The filter bar above the product grid (PRODUCT-VARIANTS-PLAN-PART2.md Phase 2): one button per option of the
// selected categories (Size ▾, Color ▾, …) and Sort ▾. A button opens a panel with the values — under the
// button on desktop (own panel: PrimeNG Popover would push the initial bundle over its 2 MB budget), a sheet
// from the bottom on phones. The sidebar keeps the categories only.
// Values: only what is in stock in the selected categories; counts follow the other options' selection
// (GET /products/filters); values that would show nothing are greyed out.
@Component({
    selector: "app-filter-bar",
    standalone: true,
    imports: [NgTemplateOutlet, DrawerModule],
    templateUrl: "./filter-bar.component.html",
    styleUrl: "./filter-bar.component.scss",
})
export class FilterBarComponent implements OnInit, OnDestroy {
    @ViewChild("bar", { static: true }) bar!: ElementRef<HTMLElement>;

    private destroy$ = new Subject<void>();
    private filterRequests$ = new Subject<filtersSubject>();
    private mobileQuery = window.matchMedia("(max-width: 768px)");
    private onMediaChange = () => this.closePanel();

    readonly SORT = SORT;
    readonly sortOptions = [
        { label: "Recommended", value: undefined },
        { label: "Price: low to high", value: sortByOptions.ASC },
        { label: "Price: high to low", value: sortByOptions.DESC },
        { label: "Top rated", value: sortByOptions.REVIEW },
    ];

    public optionFilters = signal<optionFilter[]>([]);
    public selected: optionSelection = {};
    public sortBy: sortByOptions | undefined;
    public hasCategories = false;
    public active: string | null = null; // option name (or SORT) whose panel is open
    public sheetOpen = false;
    public panelLeft: number | null = 0; // px from the bar's left edge (desktop panel); null = right-aligned

    constructor(private productsService: ProductsService) {}

    get activeFilter(): optionFilter | undefined {
        return this.optionFilters().find((f) => f.name === this.active);
    }

    get sortLabel(): string {
        return this.sortOptions.find((o) => o.value === this.sortBy)?.label ?? "Recommended";
    }

    ngOnInit() {
        this.mobileQuery.addEventListener("change", this.onMediaChange);
        // The option filters follow the categories, the search and the selection (for the counts)
        this.filterRequests$
            .pipe(
                map((f) => ({ categories: [...f.categories].sort((a, b) => a - b), searchString: f.searchString, options: f.options })),
                distinctUntilChanged((a, b) => JSON.stringify(a) === JSON.stringify(b)),
                switchMap((f) =>
                    f.categories.length === 0
                        ? of([] as optionFilter[])
                        : this.productsService.getOptionFilters(f.categories, f.searchString, f.options).pipe(catchError(() => of([] as optionFilter[]))),
                ),
                takeUntil(this.destroy$),
            )
            .subscribe((filters) => {
                this.optionFilters.set(filters);
                if (this.active && this.active !== SORT && !filters.some((f) => f.name === this.active)) this.closePanel();
                this.dropMissingSelections(filters);
            });
        // After the pipeline: filtersSubject replays the current filters at once (e.g. coming back to the page
        // with a category selected), and that first value must reach the request above
        this.productsService.filtersSubject.pipe(takeUntil(this.destroy$)).subscribe((filters) => {
            this.selected = filters.options;
            this.sortBy = filters.sortBy;
            this.hasCategories = filters.categories.length > 0;
            if (!this.hasCategories) this.closePanel();
            this.filterRequests$.next(filters);
        });
    }

    // ── Panel ──────────────────────────────────────────────────────────────────────────────────

    open(name: string, event: Event) {
        event.stopPropagation();
        if (this.active === name && !this.sheetOpen) {
            this.active = null;
            return;
        }
        this.active = name;
        if (this.mobileQuery.matches) {
            this.sheetOpen = true;
            return;
        }
        // Under the button, kept inside the bar (the panel is at most 440 px wide); Sort (at the right end)
        // opens right-aligned
        const button = event.currentTarget as HTMLElement;
        const width = this.bar.nativeElement.clientWidth;
        this.panelLeft = name === SORT ? null : Math.max(0, Math.min(button.offsetLeft, width - 440));
    }

    closePanel() {
        this.active = null;
        this.sheetOpen = false;
    }

    onSheetHidden() {
        this.closePanel();
    }

    // Desktop panel: a click outside the bar or Escape closes it
    @HostListener("document:click", ["$event"])
    onDocumentClick(event: MouseEvent) {
        if (this.active && !this.sheetOpen && !this.bar.nativeElement.contains(event.target as Node)) this.active = null;
    }

    @HostListener("document:keydown.escape")
    onEscape() {
        if (this.active && !this.sheetOpen) this.active = null;
    }

    // ── Options ────────────────────────────────────────────────────────────────────────────────

    private static key = (text: string) => text.trim().toLocaleLowerCase("en");

    isSelected(name: string, value: string): boolean {
        return (this.selected[name] ?? []).some((v) => FilterBarComponent.key(v) === FilterBarComponent.key(value));
    }

    selectedCount(name: string): number {
        return this.selected[name]?.length ?? 0;
    }

    // "Size", "Size: M", "Size: M, L", "Size: M +2"
    buttonLabel(filter: optionFilter): string {
        const values = this.selected[filter.name] ?? [];
        if (values.length === 0) return filter.name;
        return `${filter.name}: ${values.length <= 2 ? values.join(", ") : `${values[0]} +${values.length - 1}`}`;
    }

    valueLabel(filter: optionFilter, v: optionFilterValue): string {
        return `${filter.name} ${v.value}, ${v.count} product${v.count === 1 ? "" : "s"}`;
    }

    toggleValue(name: string, value: string) {
        const current = this.productsService.filtersSubject.getValue();
        const values = current.options[name] ?? [];
        const next = this.isSelected(name, value) ? values.filter((v) => FilterBarComponent.key(v) !== FilterBarComponent.key(value)) : [...values, value];
        const options = { ...current.options, [name]: next };
        if (next.length === 0) delete options[name];
        this.productsService.filtersSubject.next({ ...current, options });
    }

    // "Clear" in the panel: removes the option's selection and closes the panel (like Done)
    clearOption(name: string) {
        const current = this.productsService.filtersSubject.getValue();
        const options = { ...current.options };
        delete options[name];
        this.productsService.filtersSubject.next({ ...current, options });
        this.closePanel();
    }

    setSort(value: sortByOptions | undefined) {
        const current = this.productsService.filtersSubject.getValue();
        this.productsService.filtersSubject.next({ ...current, sortBy: value });
        this.closePanel();
    }

    // After a category or search change: selected values the new categories do not sell are dropped
    private dropMissingSelections(filters: optionFilter[]) {
        const current = this.productsService.filtersSubject.getValue();
        const kept: optionSelection = {};
        for (const [name, values] of Object.entries(current.options)) {
            const filter = filters.find((f) => FilterBarComponent.key(f.name) === FilterBarComponent.key(name));
            const still = values.filter((v) => filter?.values.some((x) => FilterBarComponent.key(x.value) === FilterBarComponent.key(v)));
            if (filter && still.length) kept[filter.name] = still;
        }
        if (JSON.stringify(kept) !== JSON.stringify(current.options)) this.productsService.filtersSubject.next({ ...current, options: kept });
    }

    ngOnDestroy() {
        this.mobileQuery.removeEventListener("change", this.onMediaChange);
        this.destroy$.next();
    }
}
