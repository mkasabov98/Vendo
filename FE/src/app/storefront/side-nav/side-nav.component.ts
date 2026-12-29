import { Component, OnDestroy, OnInit, signal } from "@angular/core";
import { ProductsService } from "../services/products.service";
import { Subject, take, takeUntil } from "rxjs";
import { CommonModule } from "@angular/common";
import { optionSelection, productCategory, sortByOptions } from "../models/products.models";
import { ButtonModule } from "primeng/button";

// The sidebar: categories. Option filters (Size, Color, …) and sorting are in the filter bar above the
// product grid (FilterBarComponent); they count here for "Clear all filters".
@Component({
    selector: "app-side-nav",
    imports: [CommonModule, ButtonModule],
    templateUrl: "./side-nav.component.html",
    styleUrl: "./side-nav.component.scss",
    standalone: true,
})
export class SideNavComponent implements OnInit, OnDestroy {
    private destroy$ = new Subject<void>();

    public productCategories = signal<productCategory[]>([]);
    public selectedCategories = signal<number[]>([]);
    public sortBy: sortByOptions | undefined = undefined;
    public selectedOptions: optionSelection = {};

    constructor(private productsService: ProductsService) {}

    get activeFilterCount(): number {
        const values = Object.values(this.selectedOptions).reduce((sum, v) => sum + v.length, 0);
        return this.selectedCategories().length + (this.sortBy ? 1 : 0) + values;
    }

    ngOnInit() {
        // Not inside fetchCategories: the selection must follow the filters also when the categories fail
        this.productsService.filtersSubject.pipe(takeUntil(this.destroy$)).subscribe((filters) => {
            this.selectedCategories.set([...filters.categories]);
            this.sortBy = filters.sortBy;
            this.selectedOptions = filters.options;
        });
        this.fetchCategories();
    }

    fetchCategories() {
        this.productsService
            .getCategories()
            .pipe(take(1))
            .subscribe({
                next: (res) => this.productCategories.set(res),
                error: () => this.productCategories.set([]), // loaded again by the page's "Try again"
            });
    }

    isCategorySelected(id: number): boolean {
        return this.selectedCategories().includes(id);
    }

    toggleCategory(id: number) {
        const current = this.selectedCategories();
        const updated = current.includes(id) ? current.filter((x) => x !== id) : [...current, id];
        this.selectedCategories.set(updated);
        const currentFilters = this.productsService.filtersSubject.getValue();
        this.productsService.filtersSubject.next({ ...currentFilters, categories: updated });
    }

    clearFilters() {
        this.sortBy = undefined;
        this.selectedCategories.set([]);
        const current = this.productsService.filtersSubject.getValue();
        this.productsService.filtersSubject.next({ ...current, categories: [], sortBy: undefined, options: {} });
    }

    ngOnDestroy(): void {
        this.destroy$.next();
    }
}
