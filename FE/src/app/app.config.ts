import { ApplicationConfig, ErrorHandler, provideBrowserGlobalErrorListeners, provideZoneChangeDetection } from '@angular/core';
import { provideRouter, withInMemoryScrolling } from '@angular/router';

import { routes } from './app.routes';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { provideAnimationsAsync } from '@angular/platform-browser/animations/async';
import { providePrimeNG } from 'primeng/config'
import Aura from '@primeuix/themes/aura'
import { authInterceptor } from './shared/interceptors/auth.interceptor';
import { apiFailureInterceptor } from './shared/interceptors/api-failure.interceptor';
import { AppErrorHandler } from './shared/monitoring/monitoring';
import { ToastService } from './shared/services/toast.service';
import { MessageService } from 'primeng/api';
import ECommercePreset from '../e-com-preset';

export const appConfig: ApplicationConfig = {
  providers: [
    provideZoneChangeDetection({ eventCoalescing: true }),
    provideBrowserGlobalErrorListeners(),
    { provide: ErrorHandler, useClass: AppErrorHandler },
    provideRouter(routes, withInMemoryScrolling({ scrollPositionRestoration: 'top' })),
    provideHttpClient(withInterceptors([authInterceptor, apiFailureInterceptor])),
    provideAnimationsAsync(),
    providePrimeNG({
        theme: {
            preset: ECommercePreset,
            options: {
                darkModeSelector: false,
                cssLayer: {
                    name: 'primeng',
                    order: 'app-styles, primeng'
                }
            }
        }
    }),
    MessageService,
    ToastService
  ]
};