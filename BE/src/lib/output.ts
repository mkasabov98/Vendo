import { writeSync } from "node:fs";

// Where log lines go: stdout, without losing lines at exit and without ever freezing the app.
// Pino's own destination retries forever when the disk is full or nobody reads the pipe, and
// process.stdout.write loses what it queued when the process exits. So: write at once, keep what
// does not fit in a small queue, and give that queue a moment at exit.

const RETRY_MS = 10;
const LAST_LINE_MS = 1000; // to empty the queue and write the fatal line
const MAX_QUEUED_BYTES = 4 * 1024 * 1024; // beyond this new lines are dropped: memory matters more

export interface Output {
    write(line: string): void;
    writeLast(line: string): void;
}

export function createStdout(): Output {
    // Touching it makes a pipe non-blocking. Errors must not crash the app.
    process.stdout.on("error", () => undefined);

    let queue: Buffer[] = [];
    let queued = 0;
    let retry: NodeJS.Timeout | undefined;

    // False when stdout is full for now.
    function drain(): boolean {
        while (queue.length > 0) {
            try {
                const written = writeSync(1, queue[0]);
                queued -= written;
                if (written === queue[0].length) queue.shift();
                else queue[0] = queue[0].subarray(written);
            } catch (err) {
                if ((err as NodeJS.ErrnoException).code === "EAGAIN") return false;
                queue = []; // full disk or closed pipe: lose the lines, keep the app
                queued = 0;
            }
        }
        return true;
    }

    function retryLater() {
        retry ??= setTimeout(() => {
            retry = undefined;
            if (!drain()) retryLater();
        }, RETRY_MS).unref();
    }

    function add(line: string) {
        const bytes = Buffer.from(line);
        queue.push(bytes);
        queued += bytes.length;
    }

    return {
        write(line) {
            if (queued > MAX_QUEUED_BYTES) return;
            add(line);
            // While a retry is waiting stdout is known to be full: just queue, keeping the order.
            if (!retry && !drain()) retryLater();
        },

        writeLast(line) {
            add(line);
            const deadline = Date.now() + LAST_LINE_MS;
            const pause = new Int32Array(new SharedArrayBuffer(4));
            while (!drain() && Date.now() < deadline) Atomics.wait(pause, 0, 0, 1);
        },
    };
}
