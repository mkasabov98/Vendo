import { Worker } from "node:worker_threads";

// Sends the last alerts of a process that is about to exit (ERROR-LOGGING-PLAN.md 3.3).
//
// The main thread is frozen until they are sent or the time is up. That is the point: after a fatal
// problem no request, timer, transaction or schema sync may continue. Closing the server and the DB
// pool is not enough, because work that already started still commits and still calls Stripe.

// Runs in the worker, with Sentry's own transport (proxy settings, TLS, gzip).
const SENDER = `
const { workerData: { signal, sdk, url, envelopes } } = require("node:worker_threads");
const done = (status) => { Atomics.store(signal, 0, status); Atomics.notify(signal, 0); };
try {
    const transport = require(sdk).makeNodeTransport({ url, recordDroppedEvent: () => undefined });
    Promise.all(envelopes.map((envelope) => transport.send(envelope)))
        .then((responses) => done(responses.at(-1)?.statusCode ?? -1), () => done(-1));
} catch {
    done(-1);
}`;

// The HTTP status of the last event, or undefined when it was not delivered in time.
export function sendBlocking(url: string, events: { event_id?: string }[], timeoutMs: number): number | undefined {
    try {
        const signal = new Int32Array(new SharedArrayBuffer(4));
        const envelopes = events.map((event) => [{ event_id: event.event_id, sent_at: new Date().toISOString() }, [[{ type: "event" }, event]]]);
        const worker = new Worker(SENDER, {
            eval: true,
            execArgv: [], // not ts-node or other preloads of the main thread
            workerData: { signal, sdk: require.resolve("@sentry/node"), url, envelopes },
        });
        worker.on("error", () => undefined);
        worker.unref();
        Atomics.wait(signal, 0, 0, timeoutMs);
        const status = Atomics.load(signal, 0);
        return status > 0 ? status : undefined;
    } catch {
        return undefined;
    }
}
