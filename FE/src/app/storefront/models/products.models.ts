export interface cardProduct {
    id: number;
    name: string;
    description: string;
    finalPrice: number; // with options: the lowest variant price
    maxPrice: number | string | null; // highest variant price: "From $X" when it is higher
    hasOptions: boolean; // the customer chooses a variant on the product page
    defaultVariantId: number | null; // products without options: the variant "Add to cart" adds
    imageUrl: string;
    stock: number; // quantity in stock
    starReview: number | null;
    reviewsCount: number;
    categoryId: number;
    isActive?: boolean;
}

export interface getProductsParams {
    pageNumber?: number;
    itemsPerPage?: number;
    categories?: number[];
    sortBy?: sortByOptions;
    searchString?: string;
}
export interface getProductsResponse {
    data: cardProduct[];
    meta: {
        totalItems: number;
        pageNumber: number;
        itemsPerPage: number;
        totalPages: number;
    };
}
export interface productCategory {
    id: number;
    categoryName: string;
}

export interface filtersSubject {
    categories: number[];
    sortBy: sortByOptions | undefined;
    searchString: string;
}

export enum sortByOptions {
    ASC = "asc",
    DESC = "desc",
    REVIEW = "reviews",
}

export interface productDetail {
    id: number;
    name: string;
    description: string;
    finalPrice: number; // with options: the lowest variant price
    maxPrice: number | string | null;
    hasOptions: boolean;
    imageUrl: string;
    stock: number; // total of the variants
    starReview: number | null;
    reviewsCount: number;
    ProductCategory: { id: number; categoryName: string };
    isActive?: boolean;
    options: productOption[]; // [] for a product without options
    variants: productVariant[]; // active variants; exactly one (the default) without options
}

// Options the customer chooses from (Size, Color, ...) and the sellable variants (one per combination)
export type optionDisplayType = "buttons" | "swatch" | "dropdown";

export interface productOptionValue {
    id: number;
    value: string;
    swatchHex: string | null;
    imageUrl: string | null;
    position: number;
}

export interface productOption {
    id: number;
    name: string;
    displayType: optionDisplayType;
    position: number;
    values: productOptionValue[];
}

export interface productVariant {
    id: number;
    sku: string | null;
    price: number;
    stock: number;
    imageUrl: string; // resolved by the backend: variant, else colour, else product image
    label: string | null; // "Red / M", null without options
    optionValueIds: number[];
    isActive: boolean;
    isDefault: boolean;
}
