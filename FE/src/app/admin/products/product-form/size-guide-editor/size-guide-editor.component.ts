import { Component, EventEmitter, Input, Output } from "@angular/core";
import { FormsModule } from "@angular/forms";
import { ButtonModule } from "primeng/button";
import { InputTextModule } from "primeng/inputtext";
import { TextareaModule } from "primeng/textarea";
import { SIZE_GUIDE_LIMITS } from "../../../../shared/models/size-guide.models";
import { addColumn, addRow, EditGuide, removeColumn, removeRow } from "./size-guide";

// The size guide table editor (PRODUCT-VARIANTS-PLAN-PART2.md Phase 3): unit, column headings, rows, note.
// Used by the categories page (the category's guide) and the product form (a product's own guide).
// Edits `guide` in place and reports every change.
@Component({
    selector: "app-size-guide-editor",
    standalone: true,
    imports: [FormsModule, ButtonModule, InputTextModule, TextareaModule],
    templateUrl: "./size-guide-editor.component.html",
    styleUrl: "./size-guide-editor.component.scss",
})
export class SizeGuideEditorComponent {
    @Input({ required: true }) guide!: EditGuide;
    @Output() changed = new EventEmitter<void>();

    readonly LIMITS = SIZE_GUIDE_LIMITS;
    readonly units: { label: string; value: EditGuide["unit"] }[] = [
        { label: "cm", value: "cm" },
        { label: "inches", value: "in" },
        { label: "Mixed / none", value: null },
    ];

    touch() {
        this.changed.emit();
    }

    setUnit(unit: EditGuide["unit"]) {
        this.guide.unit = unit;
        this.touch();
    }

    addRow() {
        addRow(this.guide);
        this.touch();
    }

    removeRow(i: number) {
        removeRow(this.guide, i);
        this.touch();
    }

    addColumn() {
        addColumn(this.guide);
        this.touch();
    }

    removeColumn(i: number) {
        removeColumn(this.guide, i);
        this.touch();
    }

    // Inputs inside @for over strings: write by index (ngModel on the loop variable would not update the array)
    setColumn(i: number, value: string) {
        this.guide.columns[i] = value;
        this.touch();
    }

    setCell(row: number, col: number, value: string) {
        this.guide.rows[row][col] = value;
        this.touch();
    }
}
