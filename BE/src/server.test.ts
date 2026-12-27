import { spawn } from "node:child_process";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import zlib from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Starts the real server in a child process. Every setting is given explicitly, so a local .env can
// neither point these tests at a real database nor at a real Sentry project.
const BE = path.resolve(__dirname, "..");
const received: string[] = [];
let sentryPort: number;
let silentPort: number; // accepts connections and never answers
let databasePort: number;
let databaseConnections = 0;
const sockets = new Set<net.Socket>();

const fakeSentry = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
        const body = Buffer.concat(chunks);
        received.push((req.headers["content-encoding"] === "gzip" ? zlib.gunzipSync(body) : body).toString());
        res.end("{}");
    });
});
const silent = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => undefined);
});
const database = net.createServer((socket) => {
    databaseConnections++;
    sockets.add(socket);
    socket.on("error", () => undefined);
});
const listen = (server: net.Server) =>
    new Promise<number>((resolve) => server.listen(0, () => resolve((server.address() as net.AddressInfo).port)));

beforeAll(async () => {
    sentryPort = await listen(fakeSentry);
    silentPort = await listen(silent);
    databasePort = await listen(database);
});
afterAll(() => {
    fakeSentry.close();
    silent.close();
    database.close();
    sockets.forEach((socket) => socket.destroy());
});

function start(env: Record<string, string>) {
    received.length = 0;
    const child = spawn(process.execPath, ["-r", "ts-node/register/transpile-only", "src/server.ts"], {
        cwd: BE,
        env: {
            ...process.env,
            PORT: "0",
            DB_HOST: "127.0.0.1",
            DB_PORT: "1", // nothing listens there
            DB_NAME: "test",
            DB_USER: "test",
            DB_PASSWORD: "test",
            DB_SYNC: "false",
            JWT_SECRET: "test-only",
            STRIPE_SECRET_KEY: "sk_test_unit",
            STRIPE_WEBHOOK_SECRET: "whsec_unit",
            BREVO_API_KEY: "test-only",
            BREVO_SENDER_EMAIL: "shop@example.com",
            LOG_LEVEL: "info",
            LOG_FORMAT: "json",
            SENTRY_DSN: `http://key@127.0.0.1:${sentryPort}/1`,
            ...env,
        },
    });
    let output = "";
    child.stdout.on("data", (data) => (output += data));
    child.stderr.on("data", (data) => (output += data));
    const timer = setTimeout(() => child.kill("SIGKILL"), 20_000);
    return new Promise<{ code: number | null; output: string; fatal: { event: string; err: { message: string } }[] }>((resolve) =>
        child.on("close", (code) => {
            clearTimeout(timer);
            const fatal = output.split("\n").filter((line) => line.startsWith('{"level":"fatal"')).map((line) => JSON.parse(line));
            resolve({ code, output, fatal });
        }),
    );
}

describe("startup failures stop the server, with one fatal line and one alert", { timeout: 30_000 }, () => {
    it("database down (B3)", async () => {
        const { code, fatal, output } = await start({});
        expect(code).toBe(1);
        expect(fatal).toHaveLength(1);
        expect(fatal[0]).toMatchObject({ event: "server.boot_failed", err: { code: "ECONNREFUSED" } });
        expect(received.join("")).toContain("server.boot_failed");
        expect(output).not.toContain("worker started");
    });

    it("port in use (B2)", async () => {
        const { code, fatal, output } = await start({ PORT: String(silentPort), DB_PORT: String(silentPort) });
        expect(code).toBe(1);
        expect(fatal).toHaveLength(1);
        expect(fatal[0]).toMatchObject({ event: "server.listen_failed", err: { code: "EADDRINUSE" } });
        expect(received.join("")).toContain("server.listen_failed");
        expect(output).not.toContain("worker started");
    });

    it("port in use: never touches the database, even while Sentry hangs (no schema sync)", async () => {
        databaseConnections = 0;
        const { code } = await start({
            PORT: String(silentPort),
            DB_PORT: String(databasePort),
            DB_SYNC: "true",
            SENTRY_DSN: `http://key@127.0.0.1:${silentPort}/1`,
        });
        expect(code).toBe(1);
        expect(databaseConnections).toBe(0);
    });

    it.each(["JWT_SECRET", "STRIPE_SECRET_KEY", "BREVO_API_KEY"])("missing %s (B4 and existing checks)", async (name) => {
        const { code, fatal } = await start({ [name]: "" });
        expect(code).toBe(1);
        expect(fatal).toHaveLength(1);
        expect(fatal[0].event).toBe("server.boot_failed");
        expect(fatal[0].err.message).toContain(name);
        expect(received.join("")).toContain(name);
    });

    it("also when Sentry hangs", async () => {
        const started = Date.now();
        const { code, fatal } = await start({ SENTRY_DSN: `http://key@127.0.0.1:${silentPort}/1` });
        expect(code).toBe(1);
        expect(fatal).toHaveLength(1);
        expect(Date.now() - started).toBeLessThan(15_000);
    });

    it("also without Sentry", async () => {
        const { code, fatal } = await start({ SENTRY_DSN: "" });
        expect(code).toBe(1);
        expect(fatal).toHaveLength(1);
        expect(received).toEqual([]);
    });
});
