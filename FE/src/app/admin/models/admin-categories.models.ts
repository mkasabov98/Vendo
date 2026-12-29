import { OptionDisplayType } from "./admin-products.models";
import { SizeGuide } from "../../shared/models/size-guide.models";

export interface AdminCategory {
    id: number;
    categoryName: string;
    isActive: boolean;
    totalProducts: number;
    activeProducts: number;
    templateOptions: string[]; // names of the category's option templates, e.g. ["Color", "Size"]
    hasSizeGuide: boolean;
}

export interface SizeGuideResponse {
    sizeGuide: SizeGuide | null;
}

// Category option templates (PRODUCT-VARIANTS-PLAN-PART2.md Phase 1): options a new product of the category
// starts with. Copied into the product; the backend stores matching names / values with this spelling.
export interface OptionTemplateValue {
    value: string;
    swatchHex: string | null;
    position: number;
}

export interface OptionTemplate {
    name: string;
    displayType: OptionDisplayType;
    position: number;
    values: OptionTemplateValue[];
}

export interface OptionTemplatesPayload {
    options: { name: string; displayType: OptionDisplayType; values: { value: string; swatchHex: string | null }[] }[];
}

export interface CategoryAnalyticsItem {
    id: number;
    categoryName: string;
    revenue: number;
    profit: number;
    unitsSold: number;
}

export interface CategoryAnalyticsResponse {
    categories: CategoryAnalyticsItem[];
    topCategoryId: number | null;
}

export interface CategoryTopProduct {
    productId: number;
    name: string;
    revenue: number;
    profit: number;
    unitsSold: number;
    createdAt: string;
}
