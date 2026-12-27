import { Component, EventEmitter, Input, Output } from "@angular/core";
import { ButtonModule } from "primeng/button";

// Shown instead of an empty state when loading failed: "no orders" would be false.
@Component({
    selector: "app-load-error",
    imports: [ButtonModule],
    standalone: true,
    template: `
        <div class="load-error" role="alert" data-test="load-error">
            <i class="pi pi-exclamation-circle" aria-hidden="true"></i>
            <p class="title">{{ title }}</p>
            <p class="detail">{{ detail }}</p>
            <p-button label="Try again" icon="pi pi-refresh" severity="secondary" (onClick)="retry.emit()" />
        </div>
    `,
    styles: `
        :host {
            display: block;
            width: 100%;
            grid-column: 1 / -1;
        }
        .load-error {
            display: flex;
            flex-direction: column;
            align-items: center;
            gap: 10px;
            padding: 3rem 1rem;
            text-align: center;
            color: var(--p-text-muted-color);
        }
        i {
            font-size: 2.5rem;
            color: var(--p-surface-400);
        }
        p {
            margin: 0;
        }
        .title {
            font-weight: 600;
            color: var(--p-text-color);
        }
        .detail {
            font-size: 0.875rem;
        }
    `,
})
export class LoadErrorComponent {
    @Input({ required: true }) title = "";
    @Input() detail = "";
    @Output() retry = new EventEmitter<void>();
}
