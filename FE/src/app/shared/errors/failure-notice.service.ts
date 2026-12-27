import { Injectable } from "@angular/core";
import { MessageService } from "primeng/api";
import { describeFailure } from "./failure";

const JUST_SHOWN_MS = 3000;
export const FAILURE_TOAST_MS = 10_000; // long enough to note the reference

// Makes sure every failed request tells the user, exactly once, with the reference.
//
// ToastService clears the previous toast, so a separate reference toast would be erased by the
// component's own one. Instead: an HTTP error reaches its subscriber synchronously, so a toast shown
// during that time is about this failure and gets the reference. If none was shown by the next
// microtask (the error was swallowed, or is shown inline), a toast is shown here.
//
// In root, because ToastService itself is provided again by several components.
@Injectable({ providedIn: "root" })
export class FailureNoticeService {
    private current?: { status: number; reference?: string; shown: boolean };
    private lastShownAt = -Infinity;

    constructor(private messageService: MessageService) {}

    failed(status: number, reference: string | undefined, quiet: boolean): void {
        const failure = { status, reference, shown: quiet };
        this.current = failure;
        queueMicrotask(() => {
            if (this.current === failure) this.current = undefined;
            if (failure.shown || Date.now() - this.lastShownAt < JUST_SHOWN_MS) return;
            this.lastShownAt = Date.now();
            this.messageService.clear();
            this.messageService.add({ severity: "error", summary: "Error", detail: describeFailure(status, reference), life: FAILURE_TOAST_MS });
        });
    }

    // Called by ToastService for every toast.
    decorate(message: string, life: number): { message: string; life: number } {
        const failure = this.current;
        if (!failure) return { message, life };
        failure.shown = true;
        this.lastShownAt = Date.now();
        let text = message || describeFailure(failure.status, failure.reference);
        if (failure.reference && !text.includes(failure.reference)) text += ` (Reference: ${failure.reference})`;
        return { message: text, life: Math.max(life, FAILURE_TOAST_MS) };
    }
}
