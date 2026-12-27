import { Injectable } from '@angular/core';
import { MessageService } from 'primeng/api';
import { FailureNoticeService } from '../errors/failure-notice.service';

@Injectable({ providedIn: 'root' })
export class ToastService {
    constructor(private messageService: MessageService, private failureNotice: FailureNoticeService) {}

    show(
        message: string,
        type: 'success' | 'info' | 'warn' | 'error' = 'info',
        life = 5000
    ) {
        // While a request failure is being handled this adds its reference
        const toast = this.failureNotice.decorate(message, life);
        this.messageService.clear();
        this.messageService.add({
            severity: type,
            summary: type[0].toUpperCase() + type.slice(1),
            detail: toast.message,
            life: toast.life,
        });
    }
}
