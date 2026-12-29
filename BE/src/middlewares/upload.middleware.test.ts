import express from "express";
import { AddressInfo } from "net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { errorHandler } from "./errorHandler";
import { MAX_UPLOAD_BYTES, uploadXlsx } from "./upload.middleware";

const app = express();
app.post("/upload", uploadXlsx, (req, res) => void res.json({ name: req.file!.originalname, size: req.file!.size }));
app.use(errorHandler);

let base = "";
let server: ReturnType<typeof app.listen>;
beforeAll(async () => {
    server = app.listen(0);
    await new Promise((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => void server.close());

function upload(name: string, bytes: number, field = "file") {
    const form = new FormData();
    form.append(field, new Blob([new Uint8Array(bytes)]), name);
    return fetch(`${base}/upload`, { method: "POST", body: form });
}

describe("uploadXlsx", () => {
    it("accepts one .xlsx file", async () => {
        const res = await upload("Stock.XLSX", 100);
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ name: "Stock.XLSX", size: 100 });
    });

    it("refuses other extensions", async () => {
        const res = await upload("stock.csv", 100);
        expect(res.status).toBe(400);
        expect((await res.json()).message).toMatch(/Only \.xlsx files/);
    });

    it("refuses files over 5 MB with 413", async () => {
        const res = await upload("big.xlsx", MAX_UPLOAD_BYTES + 1);
        expect(res.status).toBe(413);
        expect((await res.json()).message).toBe("The file is larger than 5 MB");
    });

    it("refuses a request without the file", async () => {
        expect((await upload("a.xlsx", 10, "other")).status).toBe(400);
        const res = await fetch(`${base}/upload`, { method: "POST", body: new FormData() });
        expect(res.status).toBe(400);
        expect((await res.json()).message).toMatch(/No file uploaded/);
    });
});
