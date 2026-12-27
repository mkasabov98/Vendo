import { bootstrapApplication } from '@angular/platform-browser';
import { appConfig } from './app/app.config';
import { AppComponent } from './app/app.component';
import { report } from './app/shared/monitoring/monitoring';

bootstrapApplication(AppComponent, appConfig)
  .catch((err) => {
    console.error(err);
    report(err, { event: 'browser.bootstrap_failed' });
  });
