import type { AddressInfo } from "node:net";
import http from "node:http";
import jwt from "jsonwebtoken";
import { DatabaseError, Op, UniqueConstraintError } from "sequelize";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The real app (middleware, routers, controllers) without a database: model calls are stubbed.
const captured = vi.hoisted(() => {
    // Explicit, so a local .env cannot point this at a real database or Sentry project.
    Object.assign(process.env, {
        DB_HOST: "127.0.0.1",
        DB_PORT: "1",
        DB_NAME: "test",
        DB_USER: "test",
        DB_PASSWORD: "test",
        DB_SYNC: "false",
        JWT_SECRET: "test-only",
        STRIPE_SECRET_KEY: "sk_test_unit",
        STRIPE_WEBHOOK_SECRET: "whsec_unit",
        BREVO_API_KEY: "test-only",
        BREVO_SENDER_EMAIL: "shop@example.com",
        FRONTEND_URL: "http://localhost:4200",
        TRUST_PROXY: "1",
        SENTRY_DSN: "",
    });
    return { lines: [] as any[], alerts: [] as any[] }; // eslint-disable-line @typescript-eslint/no-explicit-any
});

vi.mock("./lib/logger", async (original) => {
    const actual = await original<typeof import("./lib/logger")>();
    return {
        ...actual,
        logger: actual.createLogger({
            destination: { write: (line: string) => void captured.lines.push(JSON.parse(line)) },
            report: (level, fields, message, err) => void captured.alerts.push({ level, fields, message, err }),
        }),
    };
});
vi.mock("./services/promotions/bootstrap", async (original) => ({ ...(await original<object>()), initPromotions: async () => undefined }));
vi.mock("./jobs/staleOrderReconciliation", () => ({ startStaleOrderReconciliation: () => undefined }));
vi.mock("./services/outbox.service", async (original) => ({ ...(await original<object>()), startOutboxWorker: () => undefined }));
vi.mock("./config/database", async (original) => {
    const actual = await original<typeof import("./config/database")>();
    actual.default.authenticate = async () => undefined;
    actual.default.query = (async () => [{ total: 0 }]) as never;
    return actual;
});

import app from "./app";
import { Address } from "./models/address.model";
import { ProductCategory } from "./models/category.model";
import { Product } from "./models/product.model";
import { ProductOption } from "./models/productOption.model";
import { ProductVariant } from "./models/productVariant.model";
import { User } from "./models/user.model";

let server: http.Server;
let base: string;
beforeAll(async () => {
    await new Promise<void>((resolve) => (server = app.listen(0, () => resolve())));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => void server.close());

const customer = { id: 13, role: 0, email: "bob@example.com", tokenVersion: 0 };
const admin = { id: 1, role: 1, email: "admin@example.com", tokenVersion: 0 };
const bearer = (user: typeof admin) => ({
    authorization: `Bearer ${jwt.sign({ id: user.id, role: user.role, email: user.email, tv: 0 }, "test-only")}`,
});

beforeEach(() => {
    captured.lines.length = 0;
    captured.alerts.length = 0;
    vi.spyOn(User, "findByPk").mockImplementation((async (id: number) => [customer, admin].find((user) => user.id === id) ?? null) as never);
    vi.spyOn(Product, "findAndCountAll").mockResolvedValue({ rows: [], count: 0 } as never);
    vi.spyOn(Product, "findAll").mockResolvedValue([] as never);
    vi.spyOn(ProductCategory, "findAll").mockResolvedValue([] as never);
    vi.spyOn(ProductOption, "findAll").mockResolvedValue([] as never);
    vi.spyOn(ProductVariant, "findAll").mockResolvedValue([] as never);
    vi.spyOn(Address, "findAll").mockResolvedValue([] as never);
});
afterEach(() => vi.restoreAllMocks());

const get = (path: string, headers: Record<string, string> = {}) => fetch(base + path, { headers });
const post = (path: string, body: string, headers: Record<string, string> = {}) =>
    fetch(base + path, { method: "POST", body, headers: { "content-type": "application/json", ...headers } });
// The request line is written when the response closes, just after the client has it.
const line = (event: string) => vi.waitFor(() => {
    const found = captured.lines.find((entry) => entry.event === event);
    if (!found) throw new Error(`no ${event} line`);
    return found;
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

describe("request id", () => {
    it("is one id in the header, body, error line, request line and alert", async () => {
        vi.mocked(ProductCategory.findAll).mockRejectedValue(new Error("db exploded for bob@example.com"));
        const res = await get("/app/products/categories");
        const body = await res.json();
        const id = res.headers.get("x-request-id");

        expect(res.status).toBe(500);
        expect(id).toMatch(/^[\da-f-]{36}$/);
        expect(body).toEqual({ message: "Internal server error", requestId: id });
        expect(await line("http.unhandled_error")).toMatchObject({ level: "error", requestId: id, route: "/app/products/categories" });
        expect(await line("http.request")).toMatchObject({ level: "warn", requestId: id, status: 500 });
        expect(captured.alerts).toHaveLength(1);
        expect(captured.alerts[0].fields.requestId).toBe(id);
        expect(JSON.stringify([captured.lines, captured.alerts])).not.toContain("bob@example.com");
    });

    it("is on every kind of response, including the webhook", async () => {
        const responses = [await get("/app/products"), await get("/app/nope"), await post("/webhook", "{}"), await post("/app/auth/login", "{bad")];
        for (const res of responses) expect(res.headers.get("x-request-id")).toBeTruthy();
    });

    it("does not trust an id sent by the client", async () => {
        const res = await get("/app/products", { "x-request-id": "forged" });
        expect(res.headers.get("x-request-id")).not.toBe("forged");
    });

    it("is readable by the Angular app", async () => {
        const res = await get("/app/products", { origin: "http://localhost:4200" });
        expect(res.headers.get("access-control-expose-headers")).toContain("X-Request-Id");
    });

    it("never mixes 500 concurrent requests, through the body parser and async work", async () => {
        vi.mocked(Address.findAll).mockImplementation((async () => {
            await new Promise((resolve) => setTimeout(resolve, Math.random() * 15));
            throw new Error("failed");
        }) as never);
        const users = [customer, { ...customer, id: 14, email: "amy@example.com" }];
        vi.mocked(User.findByPk).mockImplementation((async (id: number) => users.find((user) => user.id === id)) as never);

        const sent = await Promise.all(
            Array.from({ length: 500 }, async (_, i) => {
                const user = users[i % 2];
                const res = await get("/app/address", { ...bearer(user), "content-type": "application/json" });
                return { id: res.headers.get("x-request-id"), body: await res.json(), userId: user.id };
            }),
        );
        const errors = new Map(captured.lines.filter((l) => l.event === "http.unhandled_error").map((l) => [l.requestId, l]));
        expect(errors.size).toBe(500);
        for (const { id, body, userId } of sent) {
            expect(body.requestId).toBe(id);
            expect(errors.get(id).userId).toBe(userId);
        }
    }, 20_000);
});

describe("request line (D3)", () => {
    it("skips fast, successful browsing", async () => {
        await get("/app/products");
        await settle();
        expect(captured.lines).toEqual([]);
    });

    it("logs writes", async () => {
        await post("/app/auth/login", "{}");
        expect(await line("http.request")).toMatchObject({ level: "info", method: "POST", route: "/app/auth/login", status: 400 });
    });

    it("logs slow requests", async () => {
        vi.mocked(ProductCategory.findAll).mockImplementation((() => new Promise((resolve) => setTimeout(() => resolve([]), 1050))) as never);
        await get("/app/products/categories");
        const entry = await line("http.request");
        expect(entry.status).toBe(200);
        expect(entry.durationMs).toBeGreaterThan(1000);
    });

    it("says when the client left before the response", async () => {
        vi.mocked(ProductCategory.findAll).mockImplementation((() => new Promise((resolve) => setTimeout(() => resolve([]), 200))) as never);
        await fetch(`${base}/app/products/categories`, { signal: AbortSignal.timeout(50) }).catch(() => undefined);
        expect(await line("http.request")).toMatchObject({ reason: "client_closed" });
    });

    it("has the user once authenticated", async () => {
        await fetch(`${base}/app/address/abc`, { method: "DELETE", headers: bearer(customer) });
        expect(await line("http.request")).toMatchObject({ userId: 13, status: 400 });
    });

    it("has the user with optional authentication too", async () => {
        await get("/app/review/abc", bearer(customer));
        expect(await line("http.request")).toMatchObject({ userId: 13, status: 400 });
    });

    it.each([
        ["/app/products/123abc", "/app/products/:productId"],
        ["/APP/Products/123abc", "/app/products/:productId"],
        ["/app/admin/orders/SECRETPATH", "/app/admin/orders/*"],
        ["/app/SECRETPATH/bob@example.com", "/app/*"],
        ["/SECRETPATH?token=SECRETQUERY", "/*"],
        ["/app/products/%E0SECRETPATH", "/app/products/*"],
    ])("logs the pattern of %s, never what was typed", async (path, route) => {
        await get(path);
        expect(await line("http.request")).toMatchObject({ route });
        expect(JSON.stringify(captured.lines)).not.toMatch(/SECRET|bob@example|123abc/);
    });
});

describe("levels (plan 3.4)", () => {
    it.each([
        ["validation", () => post("/app/auth/login", "{}"), 400],
        ["no token", () => get("/app/address"), 401],
        ["unknown route", () => get("/app/nope"), 404],
    ])("%s is info and never alerts", async (_name, send, status) => {
        expect((await send()).status).toBe(status);
        expect((await line("http.request")).level).toBe("info");
        expect(captured.alerts).toEqual([]);
        expect(captured.lines.filter((entry) => entry.level !== "info")).toEqual([]);
    });

    it("a rejected origin is a warning", async () => {
        const res = await get("/app/products", { origin: "https://shop.example" });
        expect(res.status).toBe(403);
        expect(await res.json()).toEqual({ message: "CORS: origin https://shop.example not allowed" });
        expect(await line("http.cors_rejected")).toMatchObject({ level: "warn", origin: "https://shop.example" });
        expect(captured.alerts).toEqual([]);
    });

    it("a rejected write by the database is a warning with a stack", async () => {
        const parent = Object.assign(new Error("Duplicate entry 'bob@example.com'"), { code: "ER_DUP_ENTRY", sql: "INSERT" });
        vi.mocked(Address.findAll).mockRejectedValue(new UniqueConstraintError({ parent } as never));
        expect((await get("/app/address", bearer(customer))).status).toBe(409);
        const entry = await line("http.db_rejected");
        expect(entry).toMatchObject({ level: "warn", err: { code: "ER_DUP_ENTRY" } });
        expect(entry.err.stack).toBeTruthy();
        expect(captured.alerts).toEqual([]);
    });

    it("a database failure is an error, logged once, without SQL", async () => {
        const parent = Object.assign(new Error("bad"), { code: "ER_LOCK_DEADLOCK", sql: "SELECT SECRET_SQL" });
        vi.mocked(Address.findAll).mockRejectedValue(new DatabaseError(parent as never));
        expect((await get("/app/address", bearer(customer))).status).toBe(500);
        await line("http.request");
        expect(captured.lines.filter((entry) => entry.level === "error")).toHaveLength(1);
        expect(JSON.stringify(captured.lines)).not.toContain("SECRET_SQL");
    });

    it("a rate limit is a warning with the ip and no e-mail", async () => {
        const headers = { "x-forwarded-for": "203.0.113.9" };
        let res!: Response;
        for (let i = 0; i < 11; i++) res = await post("/app/auth/login", `{"email":"victim@${i}.example.com"}`, headers); // a new account each time
        expect(res.status).toBe(429);
        expect(await res.json()).toEqual({ message: "Too many login attempts. Please try again in 15 minutes." });
        expect(await line("http.rate_limited")).toMatchObject({ level: "warn", limiter: "login_ip", ip: "203.0.113.9" });
        expect(JSON.stringify(captured.lines)).not.toContain("victim@");
        expect(captured.alerts).toEqual([]);
    });
});

describe("unknown routes", () => {
    it.each(["GET", "POST"])("%s gives a JSON 404 without echoing the path", async (method) => {
        const res = await fetch(`${base}/app/nope-SECRET`, { method });
        expect(res.status).toBe(404);
        expect(await res.json()).toEqual({ message: "Not found" });
    });
});

describe("bad input is a 400, and never an alert", () => {
    const HUGE = "999999999999999999999999999999";
    it.each([
        "/app/products?searchString=a&searchString=b",
        "/app/products?searchString=&searchString=",
        "/app/products?pageNumber=-1",
        `/app/products?pageNumber=${HUGE}`,
        "/app/products?itemsPerPage=-1",
        `/app/products?itemsPerPage=${HUGE}`,
        "/app/products?categories=abc",
        "/app/products?categories=1,abc",
        "/app/products?categories=1&categories=abc",
        "/app/products?categories=Infinity",
        "/app/products/variants?ids=abc",
        "/app/products/variants?ids=1e400",
        `/app/products/variants?ids=${Array.from({ length: 501 }, (_, i) => i + 1).join(",")}`,
        "/app/admin/products?searchString=a&searchString=b",
        "/app/admin/products?pageNumber=-1",
        "/app/admin/products?itemsPerPage=-1",
        "/app/admin/products?categories=Infinity",
        "/app/admin/orders?search=a&search=b",
        `/app/admin/orders?pageNumber=${HUGE}`,
        "/app/admin/users/customers?search=a&search=b",
        `/app/admin/users/customers?pageNumber=${HUGE}`,
        "/app/admin/analytics/timeseries?startDate=a&startDate=b&endDate=c",
        "/app/admin/analytics/breakdown?startDate=a&endDate=b&endDate=c",
        "/app/admin/dashboard?status=Infinity",
        "/app/admin/dashboard?categoryId=-Infinity",
    ])("B5: %s", async (path) => {
        const res = await get(path, bearer(admin));
        expect(res.status).toBe(400);
        expect((await res.json()).message).toMatch(/^Invalid/);
        expect(captured.alerts).toEqual([]);
    });

    // What the Angular app really sends (captured in a browser), and lenient values that worked before.
    it.each([
        "/app/products?pageNumber=0&itemsPerPage=20&sortBy=undefined&searchString=",
        "/app/products?pageNumber=1&itemsPerPage=50&sortBy=reviews&searchString=o'brien%20%26%20100%25%20%F0%9F%98%80&categories=1&categories=2",
        "/app/products?pageNumber=abc&itemsPerPage=0&categories=1,",
        "/app/products/variants?ids=1&ids=3",
        "/app/products/variants?ids=1,3",
        "/app/products/variants",
        "/app/admin/products?pageNumber=0&itemsPerPage=20&sortBy=rating&sortDir=desc&status=all&stockFilter=all&categories=18,13",
        "/app/admin/products?categories=abc",
        "/app/admin/orders?pageNumber=-1&itemsPerPage=-5",
    ])("still works: %s", async (path) => {
        expect((await get(path, bearer(admin))).status).toBe(200);
    });

    it.each(["constructor", "__proto__", "toString"])("sortBy=%s is the default sort, not JavaScript in the SQL", async (sortBy) => {
        expect((await get(`/app/admin/products?sortBy=${sortBy}`, bearer(admin))).status).toBe(200);
        expect(vi.mocked(Product.findAndCountAll).mock.calls[0][0]?.order).toEqual([["createdAt", "DESC"]]);
    });

    it("stockFilter=soldoutvariants: active products with options and a sold-out variant (not with status=inactive)", async () => {
        expect((await get("/app/admin/products?stockFilter=soldoutvariants", bearer(admin))).status).toBe(200);
        const where = vi.mocked(Product.findAndCountAll).mock.calls[0][0]?.where as Record<string | symbol, unknown>;
        expect(where).toMatchObject({ isActive: true, hasOptions: true });
        expect(JSON.stringify(where[Op.and])).toContain("sv.stock = 0");
        vi.mocked(Product.findAndCountAll).mockClear();
        await get("/app/admin/products?stockFilter=soldoutvariants&status=inactive", bearer(admin));
        expect(vi.mocked(Product.findAndCountAll).mock.calls[0][0]?.where).toMatchObject({ isActive: false, hasOptions: true });
    });

    it("stockFilter=lowvariants: active products with a variant below 10 (above 0)", async () => {
        expect((await get("/app/admin/products?stockFilter=lowvariants", bearer(admin))).status).toBe(200);
        const where = vi.mocked(Product.findAndCountAll).mock.calls[0][0]?.where as Record<string | symbol, unknown>;
        expect(where).toMatchObject({ isActive: true });
        expect(JSON.stringify(where[Op.and])).toContain("lv.stock > 0 AND lv.stock < 10");
    });

    it.each(["/app/products/%E0", "/app/review/%E0", "/app/products/%zz"])("B8: %s", async (path) => {
        const res = await get(path);
        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({ message: "Invalid URL" });
        expect(captured.alerts).toEqual([]);
    });

    it.each(['{"password":MySecret1!}', '{"password":x}', '{"password":"MySecret1!",}'])("B9: %s", async (body) => {
        const res = await post("/app/auth/login", body);
        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({ message: "Invalid JSON in request body" });
    });

    const b64 = (text: string) => Buffer.from(text).toString("base64url");
    const crafted = `${b64('{"alg":"HS256","typ":"JWT"}')}.${b64("not json")}.sig`;
    it("B11: a crafted token is a 401", async () => {
        const res = await get("/app/address", { authorization: `Bearer ${crafted}` });
        expect(res.status).toBe(401);
        expect(await res.json()).toEqual({ message: "Invalid authentication token" });
        expect(captured.alerts).toEqual([]);
    });

    it("B11: a crafted token on an optional route is a guest", async () => {
        expect((await get("/app/review/abc", { authorization: `Bearer ${crafted}` })).status).toBe(400);
        expect(captured.alerts).toEqual([]);
    });
});

describe("product variants (storefront reads)", () => {
    const value = (id: number, optionId: number, name: string, position: number, v: string, imageUrl: string | null = null) => ({
        optionValueId: id,
        optionValue: { id, value: v, imageUrl, position: 0, option: { id: optionId, name, position } },
    });
    const tshirt = {
        id: 7,
        name: "T-shirt",
        imageUrl: "tshirt.jpg",
        supplyPrice: "10.00",
        margin: "100.00",
        isActive: true,
        starReview: "4.50",
        ProductCategory: { categoryName: "Clothing", isActive: true },
    };
    const variantRow = (id: number, extra: object, values: ReturnType<typeof value>[]) => ({
        id,
        productId: 7,
        sku: `TSH-${id}`,
        supplyPrice: null,
        margin: null,
        finalPrice: "20.00",
        stock: 4,
        imageUrl: null,
        isActive: true,
        isDefault: false,
        archivedAt: null,
        Product: tshirt,
        variantValues: values,
        ...extra,
    });

    it("GET /app/products/:id returns the options and the active variants", async () => {
        vi.spyOn(Product, "findOne").mockResolvedValue({
            id: 7,
            imageUrl: "tshirt.jpg",
            toJSON: () => ({
                id: 7, name: "T-shirt", finalPrice: "20.00", maxPrice: "23.00", hasOptions: true, sizeGuide: null,
                ProductCategory: { id: 2, categoryName: "Clothing", sizeGuide: { unit: "cm", columns: ["Size"], rows: [["M"]] } },
            }),
        } as never);
        vi.mocked(ProductOption.findAll).mockResolvedValue([
            { id: 2, name: "Size", displayType: "buttons", position: 1, values: [{ id: 11, value: "M", swatchHex: null, imageUrl: null, position: 0 }] },
            { id: 1, name: "Color", displayType: "swatch", position: 0, values: [{ id: 20, value: "Red", swatchHex: "#c0392b", imageUrl: "red.jpg", position: 0 }] },
        ] as never);
        vi.mocked(ProductVariant.findAll).mockResolvedValue([
            variantRow(102, {}, [value(11, 2, "Size", 1, "M"), value(20, 1, "Color", 0, "Red", "red.jpg")]),
        ] as never);

        const res = await get("/app/products/7");
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body).toMatchObject({ id: 7, hasOptions: true, maxPrice: "23.00" });
        // no own guide: the category's, and only once (not also inside ProductCategory)
        expect(body.sizeGuide).toEqual({ unit: "cm", columns: ["Size"], rows: [["M"]] });
        expect(body.ProductCategory).toEqual({ id: 2, categoryName: "Clothing" });
        expect(body.options.map((o: { name: string }) => o.name)).toEqual(["Size", "Color"]); // order as loaded (position ASC in SQL)
        expect(body.variants).toEqual([
            { id: 102, sku: "TSH-102", price: 20, stock: 4, imageUrl: "red.jpg", label: "Red / M", optionValueIds: [11, 20], isActive: true, isDefault: false },
        ]);
        // storefront: only active, non-archived variants are loaded
        expect(vi.mocked(ProductVariant.findAll).mock.calls[0][0]?.where).toEqual({ productId: 7, archivedAt: null, isActive: true });
    });

    it("GET /app/products/variants returns cart lines in the order asked, without unknown ids", async () => {
        vi.mocked(ProductVariant.findAll).mockResolvedValue([
            variantRow(102, {}, [value(11, 2, "Size", 1, "M"), value(20, 1, "Color", 0, "Red", "red.jpg")]),
            variantRow(101, { isActive: false, sku: null }, [value(12, 2, "Size", 1, "S"), value(20, 1, "Color", 0, "Red", "red.jpg")]),
        ] as never);

        const res = await get("/app/products/variants?ids=999,101,102,101");
        expect(res.status).toBe(200);
        const { items } = await res.json();
        expect(items.map((i: { variantId: number }) => i.variantId)).toEqual([101, 102]);
        expect(items[1]).toEqual({
            lineId: null,
            variantId: 102,
            productId: 7,
            name: "T-shirt",
            variantLabel: "Red / M",
            options: [
                { name: "Color", value: "Red" },
                { name: "Size", value: "M" },
            ],
            sku: "TSH-102",
            price: 20,
            stock: 4,
            imageUrl: "red.jpg",
            category: "Clothing",
            starReview: "4.50",
            isActive: true,
        });
        expect(items[0].isActive).toBe(false); // inactive variant: shown, but cannot be bought
        expect(JSON.stringify(items)).not.toContain("supplyPrice"); // our cost is never sent to customers
    });
});

describe("cart lines: bad input is a 400", () => {
    const send = (method: string, path: string, body?: unknown) =>
        fetch(base + path, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { "content-type": "application/json", ...bearer(customer) } });

    it.each([
        ["POST", "/app/cart/lines", { productId: 1, quantity: 1 }], // by product: the line routes need a variant
        ["POST", "/app/cart/lines", { variantId: 1, quantity: 0 }],
        ["POST", "/app/cart/lines", { variantId: 1, quantity: 1.5 }],
        ["POST", "/app/cart/lines", { variantId: -1, quantity: 1 }],
        ["PATCH", "/app/cart/lines/abc", { quantity: 1 }],
        ["PATCH", "/app/cart/lines/1", { quantity: -1 }],
        ["PATCH", "/app/cart/lines/1", { quantity: 1, variantId: 2 }],
        ["DELETE", "/app/cart/lines/1e3", undefined],
        ["POST", "/app/cart/merge", [{ productId: 1, productQuantity: 1 }]], // the pre-variants guest cart shape
        ["POST", "/app/cart/merge", Array.from({ length: 501 }, () => ({ variantId: 1, quantity: 1 }))],
        ["POST", "/app/cart/reorder/abc", undefined],
    ])("%s %s", async (method, path, body) => {
        expect((await send(method, path, body)).status).toBe(400);
        expect(captured.alerts).toEqual([]);
    });
});

describe("admin product document: bad input is a 400", () => {
    const patch = (body: unknown) =>
        fetch(`${base}/app/admin/products/update/7`, { method: "PATCH", body: JSON.stringify(body), headers: { "content-type": "application/json", ...bearer(admin) } });

    it.each([
        [{ options: [{ name: "Size", values: [{ value: "M" }] }] }], // without variants
        [{ options: [], variants: [{ values: {}, stock: 1 }, { values: {}, stock: 1 }] }], // two variants without options
        [{ options: [{ name: "Size", values: [{ value: "M" }] }], variants: [{ values: { Color: "Red" }, stock: 1 }] }],
        [{ options: [], variants: [{ values: {}, stock: 1, finalPrice: 1 }] }], // server-controlled
        [{ hasOptions: false }],
        [{ stock: 1, options: [], variants: [{ values: {}, stock: 1 }] }],
    ])("%j", async (body) => {
        expect((await patch(body)).status).toBe(400);
        expect(captured.alerts).toEqual([]);
    });

    it("GET /app/admin/products/abc is a 400", async () => {
        expect((await get("/app/admin/products/abc", bearer(admin))).status).toBe(400);
    });
});

describe("option filters: bad input is a 400", () => {
    it.each([
        "/app/products?options=%7B",
        "/app/products?options=%5B%5D",
        "/app/products?options=%7B%22Size%22%3A%22M%22%7D",
        "/app/products?options=a&options=b",
        "/app/products/filters?categories=abc",
        "/app/products/filters?options=%7B%22Size%22%3A%5B1%5D%7D",
        "/app/products/filters?searchString=a&searchString=b",
    ])("%s", async (path) => {
        expect((await get(path)).status).toBe(400);
        expect(captured.alerts).toEqual([]);
    });

    it("without categories the filters are empty (no database query)", async () => {
        const res = await get("/app/products/filters");
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual([]);
    });
});

describe("size guides: bad input is a 400", () => {
    const send = (method: string, path: string, body: unknown, headers: Record<string, string> = bearer(admin)) =>
        fetch(`${base}${path}`, { method, body: JSON.stringify(body), headers: { "content-type": "application/json", ...headers } });
    const guide = { unit: "cm", columns: ["Size"], rows: [["S"]] };

    it.each([
        [{}],
        [{ sizeGuide: "<table>" }],
        [{ sizeGuide: { ...guide, rows: [["S", "extra"]] } }],
        [{ sizeGuide: guide, categoryName: "x" }],
    ])("PUT category %j", async (body) => {
        expect((await send("PUT", "/app/admin/categories/2/size-guide", body)).status).toBe(400);
        expect(captured.alerts).toEqual([]);
    });

    it("a product's own guide is validated too; the routes are admin only", async () => {
        expect((await send("PATCH", "/app/admin/products/update/7", { sizeGuide: { ...guide, columns: [] } })).status).toBe(400);
        expect((await get("/app/admin/categories/abc/size-guide", bearer(admin))).status).toBe(400);
        expect((await get("/app/admin/categories/2/size-guide")).status).toBe(401);
        expect((await send("PUT", "/app/admin/categories/2/size-guide", { sizeGuide: null }, {})).status).toBe(401);
    });
});

describe("category option templates: bad input is a 400", () => {
    const put = (path: string, body: unknown, headers: Record<string, string> = bearer(admin)) =>
        fetch(`${base}${path}`, { method: "PUT", body: JSON.stringify(body), headers: { "content-type": "application/json", ...headers } });

    it.each([
        [{}],
        [{ options: [{ name: "Size", values: [] }] }],
        [{ options: [{ name: "Size", values: [{ value: "M" }] }, { name: "SIZE", values: [{ value: "L" }] }] }],
        [{ options: [{ name: "Color", values: [{ value: "Red", swatchHex: "#red" }] }] }],
        [{ options: [{ name: "Size", values: [{ value: "M" }] }], categoryId: 3 }],
    ])("%j", async (body) => {
        expect((await put("/app/admin/categories/2/option-templates", body)).status).toBe(400);
        expect(captured.alerts).toEqual([]);
    });

    it("a bad category id is a 400, and the routes are admin only", async () => {
        expect((await get("/app/admin/categories/abc/option-templates", bearer(admin))).status).toBe(400);
        expect((await put("/app/admin/categories/abc/option-templates", { options: [] })).status).toBe(400);
        expect((await get("/app/admin/categories/2/option-templates")).status).toBe(401);
        expect((await put("/app/admin/categories/2/option-templates", { options: [] }, {})).status).toBe(401);
    });
});
