import { HttpClient } from "@angular/common/http";
import { Injectable } from "@angular/core";
import { BehaviorSubject, Observable, ObservableLike } from "rxjs";
import { filtersSubject, getProductsParams, getProductsResponse, optionFilter, optionSelection, productCategory, productDetail } from "../models/products.models";
import { environment } from "../../../environments/environment";
import { cartProduct } from "../models/cart.models";

@Injectable({
    providedIn: "root",
})
export class ProductsService {
    private initialFilters: filtersSubject = {
        categories: [],
        sortBy: undefined,
        searchString: "",
        options: {},
    };
    public filtersSubject = new BehaviorSubject<filtersSubject>(this.initialFilters);
    constructor(private http: HttpClient) {}

    public getProducts(params: getProductsParams): Observable<getProductsResponse> {
        // `options` only when something is selected (HttpParams would send undefined as the text "undefined")
        const { options, ...rest } = params;
        return this.http.get<getProductsResponse>(`${environment.apiUrl}/products`, {
            observe: "body",
            params: { ...rest, ...(options && { options }) },
        });
    }

    // The option filters (Size, Color, …) of the selected categories, with counts for the current selection
    public getOptionFilters(categories: number[], searchString: string, options: optionSelection): Observable<optionFilter[]> {
        const selection = ProductsService.selectionParam(options);
        return this.http.get<optionFilter[]>(`${environment.apiUrl}/products/filters`, {
            params: { categories: categories.join(","), ...(searchString && { searchString }), ...(selection && { options: selection }) },
        });
    }

    // The `options` request parameter: JSON, or undefined when nothing is selected
    public static selectionParam(options: optionSelection): string | undefined {
        const used = Object.entries(options).filter(([, values]) => values.length > 0);
        return used.length ? JSON.stringify(Object.fromEntries(used)) : undefined;
    }

    // The guest cart's lines (the browser keeps only variant ids and quantities)
    public getVariantsForCart(variantIds: number[]): Observable<{ items: cartProduct[] }> {
        return this.http.get<{ items: cartProduct[] }>(`${environment.apiUrl}/products/variants`, {
            observe: "body",
            params: { ids: variantIds.join(",") },
        });
    }

    public getCategories(): Observable<productCategory[]> {
        return this.http.get<productCategory[]>(`${environment.apiUrl}/products/categories`, {
            observe: "body",
        });
    }

    public getProductById(id: number): Observable<productDetail> {
        return this.http.get<productDetail>(`${environment.apiUrl}/products/${id}`);
    }
}
