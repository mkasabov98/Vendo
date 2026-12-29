import type { OptionDisplayType } from "../../models/productOption.model";
import { nameKey } from "./pricing";

// Defaults for options that are not in the category's templates, so a product created from Excel
// (EXCEL-TEMPLATES-PLAN.md Phase 7) looks like one made in the admin form. The same rules as the form's
// catalog-editor.ts (FE): keep the two in step.

// Colours as swatches; many or long values as a dropdown; otherwise buttons.
export function suggestDisplayType(name: string, values: string[]): OptionDisplayType {
    if (/^(colou?r|colours?|colors?)$/i.test(name.trim())) return "swatch";
    if (values.length > 8 || values.some((v) => v.trim().length > 8)) return "dropdown";
    return "buttons";
}

const COMMON_COLOURS: [string, string][] = [
    ["Black", "#1f1f1f"], ["White", "#f5f5f5"], ["Grey", "#9e9e9e"], ["Silver", "#c0c0c0"], ["Charcoal", "#36454f"],
    ["Navy", "#1f2a44"], ["Blue", "#2e86c1"], ["Light Blue", "#b4d4ee"], ["Sky Blue", "#8cc4e8"], ["Teal", "#008080"],
    ["Green", "#27ae60"], ["Olive", "#6b6b3a"], ["Sage", "#9caf88"], ["Mint", "#a8e6cf"], ["Yellow", "#f2c230"],
    ["Gold", "#d4af37"], ["Orange", "#e67e22"], ["Red", "#c0392b"], ["Burgundy", "#7a1f32"], ["Maroon", "#800000"],
    ["Pink", "#f2b8c6"], ["Purple", "#8e44ad"], ["Lilac", "#c8a2c8"], ["Brown", "#7b4a2a"], ["Tan", "#c9a27e"],
    ["Khaki", "#b5a26a"], ["Beige", "#d9c7a7"], ["Cream", "#f3ead3"],
];
const COLOUR_NAMES: Record<string, string> = { ...Object.fromEntries(COMMON_COLOURS.map(([name, hex]) => [nameKey(name), hex])), gray: "#9e9e9e" };

// The swatch colour of a colour name ("Navy" -> "#1f2a44"); grey when unknown (the admin can change it).
export function swatchFor(value: string): string {
    return COLOUR_NAMES[nameKey(value)] ?? "#9e9e9e";
}
