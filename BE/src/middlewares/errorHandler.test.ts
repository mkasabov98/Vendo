import { Request, Response } from "express";
import { DatabaseError } from "sequelize";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NotFoundError } from "../errors/AppError";
import { errorHandler } from "./errorHandler";

const written = vi.hoisted(() => [] as string[]);
vi.mock("../lib/logger", async (original) => {
    const actual = await original<typeof import("../lib/logger")>();
    return { ...actual, logger: actual.createLogger({ destination: { write: (line: string) => void written.push(line) } }) };
});
beforeEach(() => void (written.length = 0));

function handle(err: unknown, url = "/app/products", headersSent = false) {
    const res = { headersSent, status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() };
    const destroy = vi.fn();
    const next = vi.fn();
    errorHandler(err, { method: "GET", originalUrl: url, socket: { destroy } } as unknown as Request, res as unknown as Response, next);
    return { res, destroy, next, logged: written.join("") };
}

describe("errorHandler logging", () => {
    it("logs a 500 without the error object", () => {
        const parent = Object.assign(new Error("injected"), { code: "ER_X", sql: "INSERT INTO", parameters: ["victim@example.com"] });
        const { res, logged } = handle(new DatabaseError(parent as never));
        expect(res.status).toHaveBeenCalledWith(500);
        expect(res.json).toHaveBeenCalledWith({ message: "Internal server error", requestId: undefined });
        expect(logged).toContain("ER_X");
        expect(logged).not.toMatch(/INSERT INTO|victim@/);
    });

    it("logs neither query string nor typed path", () => {
        const { logged } = handle(new Error("boom"), "/app/x/bob@shop.com?search=QUERY_VALUE");
        expect(logged).toContain("http.unhandled_error");
        expect(logged).not.toMatch(/QUERY_VALUE|bob@shop/);
    });

    it("does not log a client error", () => {
        const { res, logged } = handle(new NotFoundError());
        expect(res.status).toHaveBeenCalledWith(404);
        expect(logged).toBe("");
    });

    it("keeps a URIError of our own code a 500", () => {
        expect(handle(new URIError("URI malformed")).res.status).toHaveBeenCalledWith(500);
    });

    it("after headers were sent: logs safely and closes, without Express printing the raw stack", () => {
        const { res, destroy, next, logged } = handle(new Error("failed for bob@shop.com"), "/app/x", true);
        expect(next).not.toHaveBeenCalled();
        expect(destroy).toHaveBeenCalled();
        expect(res.status).not.toHaveBeenCalled();
        expect(logged).toContain("http.unhandled_error");
        expect(logged).not.toContain("bob@shop");
    });
});
