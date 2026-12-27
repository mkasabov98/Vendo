import { captureException, init, withScope } from "@sentry/angular";
import { safeError } from "./scrub";

// The only file that knows Sentry. Imported with import() by monitoring.ts, on the first error only:
// in the initial bundle it would break the 2 MB budget, and with it the production build.

export interface Report {
    error: unknown;
    tags: Record<string, string>;
    fingerprint?: string[];
}

export function start(dsn: string, environment: string): void {
    init({
        dsn,
        environment,
        // monitoring.ts is the only sender. Sentry v11 would otherwise collect URLs with their query,
        // clicks and console output, headers, and the visitor's IP.
        defaultIntegrations: false,
        dataCollection: { userInfo: false, cookies: false, httpHeaders: false, httpBodies: [], urlQueryParams: false },
        sendClientReports: false,
        beforeSend: (event) => ({
            type: undefined,
            event_id: event.event_id,
            timestamp: event.timestamp,
            platform: event.platform,
            level: event.level,
            environment: event.environment,
            sdk: event.sdk,
            fingerprint: event.fingerprint,
            tags: event.tags,
            exception: event.exception,
        }),
    });
}

export function send({ error, tags, fingerprint }: Report): void {
    const clean = safeError(error);
    withScope((scope) => {
        scope.setTags(tags);
        if (fingerprint) scope.setFingerprint(fingerprint);
        captureException(clean);
    });
}
