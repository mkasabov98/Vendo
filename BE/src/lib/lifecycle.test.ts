import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// The guarantee: after a fatal problem the process does no more work, however slow Sentry is.
// A child process crashes while it has timers, promises and I/O pending that would each "work".
const BE = path.resolve(__dirname, "../..");
let slowPort: number; // stands for a Sentry that never answers
let workPort: number; // stands for Stripe, Brevo or MySQL
let workRequests = 0;
const sockets = new Set<net.Socket>();
const slow = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => undefined);
});
const work = http.createServer((_req, res) => {
    workRequests++;
    res.end();
});
const listen = (server: net.Server) =>
    new Promise<number>((resolve) => server.listen(0, () => resolve((server.address() as net.AddressInfo).port)));

beforeAll(async () => {
    slowPort = await listen(slow);
    workPort = await listen(work);
});
afterAll(() => {
    slow.close();
    work.close();
    sockets.forEach((socket) => socket.destroy());
});

function crash(how: string, env: Record<string, string> = {}) {
    const script = `
        require("./src/instrument");
        const { markStarted, fatalExit } = require("./src/lib/lifecycle");
        markStarted();
        const work = (name) => { require("fs").writeSync(1, "WORK " + name + "\\n"); require("http").get("http://127.0.0.1:${workPort}/").on("error", () => {}); };
        setTimeout(() => {
            setTimeout(() => work("timer"), 50);
            setImmediate(() => work("immediate"));
            Promise.resolve().then(() => new Promise((r) => setTimeout(r, 5))).then(() => work("promise"));
            ${how}
        }, 20);`;
    const child = spawn(process.execPath, ["-r", "ts-node/register/transpile-only", "-e", script], {
        cwd: BE,
        env: { ...process.env, SENTRY_DSN: `http://key@127.0.0.1:${slowPort}/1`, LOG_LEVEL: "info", LOG_FORMAT: "json", ...env },
    });
    let output = "";
    child.stdout.on("data", (data) => (output += data));
    child.stderr.on("data", (data) => (output += data));
    const timer = setTimeout(() => child.kill("SIGKILL"), 20_000);
    return new Promise<{ code: number | null; output: string }>((resolve) =>
        child.on("close", (code) => {
            clearTimeout(timer);
            resolve({ code, output });
        }),
    );
}

describe("nothing runs after a fatal problem", { timeout: 30_000 }, () => {
    it.each([
        ["uncaught exception", `throw new Error("boom");`],
        ["fatalExit", `fatalExit("server.listen_failed", new Error("busy"), "Cannot listen");`],
    ])("%s, with Sentry hanging", async (_name, how) => {
        workRequests = 0;
        const { code, output } = await crash(how);
        expect(code).toBe(1);
        expect(output).toContain('"level":"fatal"');
        expect(output).not.toContain("WORK");
        expect(workRequests).toBe(0);
    });

    it("says when the fatal alert was not delivered", async () => {
        const { output } = await crash(`throw new Error("boom");`);
        expect(output).toContain("monitoring.delivery_failed");
    });

    it.each(["json", "pretty"])("the last line is written in %s format", async (format) => {
        const { code, output } = await crash(`throw new Error("boom");`, { LOG_FORMAT: format, SENTRY_DSN: "" });
        expect(code).toBe(1);
        expect(output).toContain("Unexpected crash");
    });
});

describe("a broken stdout cannot freeze the process", { timeout: 30_000 }, () => {
    const run = (script: string, stdout: "pipe" | number) => {
        const code = `require("./src/instrument"); require("./src/lib/lifecycle").markStarted(); ${script}`;
        const child = spawn(process.execPath, ["-r", "ts-node/register/transpile-only", "-e", code], {
            cwd: BE,
            env: { ...process.env, SENTRY_DSN: "", LOG_LEVEL: "info", LOG_FORMAT: "json" },
            stdio: ["ignore", stdout, "ignore"],
        });
        const timer = setTimeout(() => child.kill("SIGKILL"), 8000);
        const exited = new Promise<number | null>((resolve) => child.on("exit", (status) => (clearTimeout(timer), resolve(status))));
        return { child, exited };
    };

    it.skipIf(!existsSync("/dev/full"))("full disk", async () => {
        const fd = openSync("/dev/full", "w");
        const { exited } = run(`throw new Error("boom");`, fd);
        expect(await exited).toBe(1);
        closeSync(fd);
    });

    // Pipes are synchronous on Windows, for console.log as well.
    it.skipIf(process.platform === "win32")("pipe that nobody reads", async () => {
        const { child, exited } = run(
            `const { logger } = require("./src/lib/logger");
             for (let i = 0; i < 5000; i++) logger.info({ event: "fill", reason: "x".repeat(200) });
             setTimeout(() => { throw new Error("boom"); }, 10);`,
            "pipe",
        );
        child.stdout.pause();
        expect(await exited).toBe(1);
        child.stdout.destroy();
    });
});
