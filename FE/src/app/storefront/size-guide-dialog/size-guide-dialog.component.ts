import { Component, EventEmitter, Input, Output } from "@angular/core";
import { DialogModule } from "primeng/dialog";
import { SizeGuide } from "../../shared/models/size-guide.models";

// The size guide dialog of the product page (PRODUCT-VARIANTS-PLAN-PART2.md Phase 3): unit, table (the size column
// stays visible while it scrolls sideways on phones), the chosen size's row highlighted, note.
@Component({
    selector: "app-size-guide-dialog",
    standalone: true,
    imports: [DialogModule],
    templateUrl: "./size-guide-dialog.component.html",
    styleUrl: "./size-guide-dialog.component.scss",
})
export class SizeGuideDialogComponent {
    @Input() visible = false;
    @Output() visibleChange = new EventEmitter<boolean>();
    @Input() guide: SizeGuide | null = null;
    @Input() chosenSize: string | null = null; // the size the customer has chosen (its row is highlighted)

    isChosen(row: string[]): boolean {
        return !!this.chosenSize && row[0]?.trim().toLowerCase() === this.chosenSize.trim().toLowerCase();
    }
}
