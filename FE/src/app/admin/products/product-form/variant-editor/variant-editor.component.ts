import { Component, EventEmitter, Input, Output } from "@angular/core";
import { CurrencyPipe } from "@angular/common";
import { FormsModule } from "@angular/forms";
import { ButtonModule } from "primeng/button";
import { InputTextModule } from "primeng/inputtext";
import { SelectModule } from "primeng/select";
import { CheckboxModule } from "primeng/checkbox";
import { ToggleSwitchModule } from "primeng/toggleswitch";
import { TooltipModule } from "primeng/tooltip";
import { CatalogEditor, EditVariant } from "./catalog-editor";
import { OptionEditorComponent } from "../option-editor/option-editor.component";
import { OptionTemplate } from "../../../models/admin-categories.models";

type BulkAction = "setStock" | "addStock" | "setSupply" | "setMargin" | "inheritPrice" | "activate" | "deactivate";

// Options (Size, Color, ...; the option cards are OptionEditorComponent) and the variant grid of the product form. All state lives in CatalogEditor;
// this component only renders it and reports changes (for the form's "unsaved changes" and active state).
@Component({
    selector: "app-variant-editor",
    standalone: true,
    imports: [FormsModule, CurrencyPipe, ButtonModule, InputTextModule, SelectModule, CheckboxModule, ToggleSwitchModule, TooltipModule, OptionEditorComponent],
    templateUrl: "./variant-editor.component.html",
    styleUrl: "./variant-editor.component.scss",
})
export class VariantEditorComponent {
    @Input({ required: true }) editor!: CatalogEditor;
    @Input() defaults: { supplyPrice: number | null; margin: number | null } = { supplyPrice: null, margin: null };
    @Input() productName = "";
    @Input() templates: OptionTemplate[] = []; // the category's option templates
    @Input() templateSource = ""; // the category's name
    @Input() focusVariantId: number | null = null; // highlighted row (the variant the admin opened the form for)
    @Output() changed = new EventEmitter<void>();

    readonly bulkActions: { label: string; value: BulkAction; needsValue: boolean }[] = [
        { label: "Set stock to", value: "setStock", needsValue: true },
        { label: "Add to stock (− to remove)", value: "addStock", needsValue: true },
        { label: "Set supply price to", value: "setSupply", needsValue: true },
        { label: "Set margin % to", value: "setMargin", needsValue: true },
        { label: "Use the product's price", value: "inheritPrice", needsValue: false },
        { label: "Activate", value: "activate", needsValue: false },
        { label: "Deactivate", value: "deactivate", needsValue: false },
    ];

    imageRowOpen: Record<string, boolean> = {}; // variant key -> own image input shown
    bulkAction: BulkAction = "setStock";
    bulkValue: number | null = null;

    get selectionOptions(): { label: string; value: number }[] {
        return this.editor.options.flatMap((o) => o.values.map((v) => ({ label: `${o.name || "Option"}: ${v.value}`, value: v.uid })));
    }

    get bulkNeedsValue(): boolean {
        return this.bulkActions.find((a) => a.value === this.bulkAction)?.needsValue ?? false;
    }

    get allSelected(): boolean {
        const rows = this.editor.includedRows;
        return rows.length > 0 && rows.every((r) => r.selected);
    }

    touch() {
        this.changed.emit();
    }

    // ── Grid ───────────────────────────────────────────────────────────────────────────────────

    price(row: EditVariant): number | null {
        return this.editor.price(row, this.defaults);
    }

    toggleAll(selected: boolean) {
        this.editor.selectAll(selected);
    }

    selectWithValue(uid: number | null) {
        if (uid !== null) this.editor.selectWithValue(uid);
    }

    // Empty number input = null (the price fields then inherit the product's)
    num(value: unknown): number | null {
        return value === "" || value === null || value === undefined || Number.isNaN(Number(value)) ? null : Number(value);
    }

    applyBulk() {
        const value = this.bulkValue;
        if (this.bulkNeedsValue && value === null) return;
        switch (this.bulkAction) {
            case "setStock":
                this.editor.setStock(Math.max(0, Math.round(value!)));
                break;
            case "addStock":
                this.editor.addStock(Math.round(value!));
                break;
            case "setSupply":
                this.editor.setSupplyPrice(value);
                break;
            case "setMargin":
                this.editor.setMargin(value);
                break;
            case "inheritPrice":
                this.editor.setSupplyPrice(null);
                this.editor.setMargin(null);
                break;
            case "activate":
                this.editor.setActive(true);
                break;
            case "deactivate":
                this.editor.setActive(false);
                break;
        }
        this.touch();
    }

    generateSkus() {
        this.editor.generateSkus(this.productName);
        this.touch();
    }
}
