import { Component, EventEmitter, Input, Output } from "@angular/core";
import { FormsModule } from "@angular/forms";
import { ButtonModule } from "primeng/button";
import { InputTextModule } from "primeng/inputtext";
import { SelectModule } from "primeng/select";
import { TooltipModule } from "primeng/tooltip";
import { CatalogEditor, COMMON_COLOUR_TEMPLATE, EditOption, EditValue, isColourOption, LIMITS, optionKey, swatchFor } from "../variant-editor/catalog-editor";
import { OptionDisplayType } from "../../../models/admin-products.models";
import { OptionTemplate, OptionTemplateValue } from "../../../models/admin-categories.models";

// The option cards (name, display type, value chips, colours, images): used by the product form (inside the
// variant editor) and by the category "Options" dialog, which edits the category's templates
// (PRODUCT-VARIANTS-PLAN-PART2.md Phase 1). All state lives in CatalogEditor.
//
// With `templates` (the product's category templates), an option that has a template shows the template's
// values as a palette: chosen ones solid, the others faded, one click switches a value on or off. Values the
// admin typed that are not in the template follow as normal chips, with a hint.
// A colour option ("Color" / "Colour") of a category without a colour template gets the same palette with
// common colours (`commonColours`; off in the templates dialog, which edits the values themselves).
@Component({
    selector: "app-option-editor",
    standalone: true,
    imports: [FormsModule, ButtonModule, InputTextModule, SelectModule, TooltipModule],
    templateUrl: "./option-editor.component.html",
    styleUrl: "./option-editor.component.scss",
})
export class OptionEditorComponent {
    @Input({ required: true }) editor!: CatalogEditor;
    @Input() templates: OptionTemplate[] = [];
    @Input() templateSource = ""; // category name, for the hints ("the Clothing template")
    @Input() allowImages = true; // per-value images (products only)
    @Input() commonColours = true; // palette of common colours for colour options without a template
    @Output() changed = new EventEmitter<void>();

    readonly LIMITS = LIMITS;
    readonly Math = Math;
    readonly displayTypes: { label: string; value: OptionDisplayType }[] = [
        { label: "Buttons", value: "buttons" },
        { label: "Colour swatches", value: "swatch" },
        { label: "Dropdown", value: "dropdown" },
    ];

    newValueText: Record<number, string> = {}; // option uid -> text typed in "Add values"
    valueImageOpen: Record<number, boolean> = {}; // value uid -> image input shown

    touch() {
        this.changed.emit();
    }

    // ── Templates ──────────────────────────────────────────────────────────────────────────────

    // The category's templates, plus the common colours when the category has no colour template
    get palettes(): OptionTemplate[] {
        const common = this.commonColours && !this.templates.some((t) => isColourOption(t.name));
        return common ? [...this.templates, COMMON_COLOUR_TEMPLATE] : this.templates;
    }

    templateOf(option: EditOption): OptionTemplate | undefined {
        return this.editor.templateOf(option, this.palettes);
    }

    isCommon(template: OptionTemplate): boolean {
        return template === COMMON_COLOUR_TEMPLATE;
    }

    chosen(option: EditOption, tv: OptionTemplateValue): EditValue | undefined {
        return this.editor.chosenValue(option, tv);
    }

    chosenCount(option: EditOption, template: OptionTemplate): number {
        return template.values.filter((tv) => this.chosen(option, tv)).length;
    }

    // Values outside the palette shown for the option (typed by the admin): listed as normal chips
    otherValues(option: EditOption, template: OptionTemplate): EditValue[] {
        return this.editor.valuesNotInTemplate(option, [template]);
    }

    // Values outside the category's template (hint; not for the common colours)
    notInTemplate(option: EditOption): EditValue[] {
        return this.templates.length ? this.editor.valuesNotInTemplate(option, this.templates) : [];
    }

    offTemplateText(option: EditOption): string {
        return this.notInTemplate(option)
            .map((v) => v.value.trim())
            .join(", ");
    }

    toggle(option: EditOption, tv: OptionTemplateValue) {
        this.editor.toggleTemplateValue(option, tv, this.palettes);
        this.touch();
    }

    selectAll(option: EditOption) {
        this.editor.addTemplateValues(option, this.editor.missingTemplateValues(option, this.palettes), this.palettes);
        this.touch();
    }

    selectNone(option: EditOption) {
        this.editor.removeTemplateValues(option, this.palettes);
        this.touch();
    }

    swatch(tv: OptionTemplateValue): string {
        return tv.swatchHex ?? swatchFor(tv.value);
    }

    // ── Options ────────────────────────────────────────────────────────────────────────────────

    addOption() {
        const taken = (name: string) => this.editor.options.some((o) => optionKey(o.name) === optionKey(name));
        // Offer the category's next template option first, else "Size"
        const next = this.templates.find((t) => !taken(t.name))?.name ?? (taken("Size") ? "" : "Size");
        const option = this.editor.addOption(next);
        const template = this.templates.find((t) => optionKey(t.name) === optionKey(next));
        if (template) this.editor.setDisplayType(option, template.displayType);
        this.newValueText[option.uid] = "";
        this.touch();
    }

    removeOption(option: EditOption) {
        this.editor.removeOption(option.uid);
        this.touch();
    }

    renameOption(option: EditOption, name: string) {
        this.editor.renameOption(option, name);
        this.touch();
    }

    setDisplayType(option: EditOption, type: OptionDisplayType) {
        this.editor.setDisplayType(option, type);
        if (type === "swatch") for (const v of option.values) v.swatchHex ??= swatchFor(v.value);
        this.touch();
    }

    addValues(option: EditOption) {
        const text = this.newValueText[option.uid] ?? "";
        if (this.editor.addValues(option, text) > 0 || text.trim()) this.newValueText[option.uid] = "";
        this.touch();
    }

    removeValue(option: EditOption, uid: number) {
        this.editor.removeValue(option, uid);
        this.touch();
    }

    clearValues(option: EditOption) {
        this.editor.clearValues(option);
        this.touch();
    }
}
