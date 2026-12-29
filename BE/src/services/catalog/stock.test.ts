import { beforeEach, describe, expect, it, vi } from "vitest";

// Stock service with the models stubbed (no database), like money.test.ts.
vi.hoisted(() => {
    Object.assign(process.env, { DB_HOST: "127.0.0.1", DB_PORT: "1", DB_NAME: "test", DB_USER: "test", DB_PASSWORD: "test" });
});
vi.mock("./aggregates", () => ({ recomputeProductAggregates: vi.fn(async () => undefined), deactivateSoldOut: vi.fn(async () => []) }));

import type { Transaction } from "sequelize";
import { Product } from "../../models/product.model";
import { ProductVariant } from "../../models/productVariant.model";
import { deactivateSoldOut, recomputeProductAggregates } from "./aggregates";
import { returnStock, sumByVariant, takeStock } from "./stock";

const transaction = { LOCK: { UPDATE: "UPDATE" } } as unknown as Transaction;
let variantStock: Record<number, { productId: number; stock: number }>;

beforeEach(() => {
    vi.restoreAllMocks();
    vi.mocked(recomputeProductAggregates).mockClear();
    vi.mocked(deactivateSoldOut).mockClear();
    variantStock = { 11: { productId: 1, stock: 3 }, 12: { productId: 1, stock: 5 }, 21: { productId: 2, stock: 1 } };
    vi.spyOn(Product, "findAll").mockResolvedValue([] as never);
    vi.spyOn(Product, "update").mockResolvedValue([0] as never);
    vi.spyOn(ProductVariant, "findAll").mockImplementation((async (opts: { where: { id: number[] } }) =>
        opts.where.id.filter((id) => variantStock[id]).map((id) => ({ id, ...variantStock[id] }))) as never);
    vi.spyOn(ProductVariant, "decrement").mockResolvedValue([] as never);
    vi.spyOn(ProductVariant, "increment").mockResolvedValue([] as never);
});

describe("sumByVariant", () => {
    it("merges lines of the same variant and sorts by variant id", () => {
        expect(
            sumByVariant([
                { productId: 2, variantId: 21, quantity: 1 },
                { productId: 1, variantId: 11, quantity: 2 },
                { productId: 1, variantId: 11, quantity: 2 },
            ]),
        ).toEqual([
            { productId: 1, variantId: 11, quantity: 4 },
            { productId: 2, variantId: 21, quantity: 1 },
        ]);
    });
});

describe("takeStock", () => {
    it("sums lines of the same variant before checking: 2 + 2 against a stock of 3 is a shortage", async () => {
        const result = await takeStock(
            [
                { productId: 1, variantId: 11, quantity: 2 },
                { productId: 1, variantId: 11, quantity: 2 },
            ],
            transaction,
        );
        expect(result).toEqual({ ok: false, shortages: [{ variantId: 11, productId: 1, wanted: 4, available: 3 }] });
        expect(ProductVariant.decrement).not.toHaveBeenCalled();
        expect(recomputeProductAggregates).not.toHaveBeenCalled();
    });

    it("reports a variant that no longer exists, or belongs to another product", async () => {
        const result = await takeStock(
            [
                { productId: 1, variantId: 99, quantity: 1 },
                { productId: 1, variantId: 21, quantity: 1 },
            ],
            transaction,
        );
        expect(result).toEqual({
            ok: false,
            shortages: [
                { variantId: 21, productId: 1, wanted: 1, available: 1 },
                { variantId: 99, productId: 1, wanted: 1, available: 0 },
            ],
        });
    });

    it("takes the stock of every variant, recomputes the products and deactivates sold-out products", async () => {
        const result = await takeStock(
            [
                { productId: 2, variantId: 21, quantity: 1 },
                { productId: 1, variantId: 12, quantity: 5 },
            ],
            transaction,
        );
        expect(result).toEqual({ ok: true });
        expect(vi.mocked(ProductVariant.decrement).mock.calls.map((c) => [c[1].by, (c[1].where as { id: number }).id])).toEqual([
            [5, 12],
            [1, 21],
        ]);
        expect(recomputeProductAggregates).toHaveBeenCalledWith([1, 2], transaction);
        expect(deactivateSoldOut).toHaveBeenCalledWith([1, 2], transaction); // the shared rule (aggregates.ts)
    });

    it("locks products before variants, each in id order", async () => {
        const order: string[] = [];
        vi.mocked(Product.findAll).mockImplementation((async (opts: { where: { id: number[] } }) => {
            order.push(`products ${opts.where.id.join(",")}`);
            return [];
        }) as never);
        const variantFindAll = vi.mocked(ProductVariant.findAll).getMockImplementation()!;
        vi.mocked(ProductVariant.findAll).mockImplementation((async (opts: { where: { id: number[] } }) => {
            order.push(`variants ${opts.where.id.join(",")}`);
            return variantFindAll(opts as never);
        }) as never);

        await takeStock(
            [
                { productId: 2, variantId: 21, quantity: 1 },
                { productId: 1, variantId: 12, quantity: 1 },
                { productId: 1, variantId: 11, quantity: 1 },
            ],
            transaction,
        );
        expect(order).toEqual(["products 1,2", "variants 11,12,21"]);
    });
});

describe("returnStock", () => {
    it("returns the summed stock, skips variants that no longer exist and never reactivates products", async () => {
        await returnStock(
            [
                { productId: 1, variantId: 11, quantity: 1 },
                { productId: 1, variantId: 11, quantity: 2 },
                { productId: 3, variantId: 99, quantity: 1 },
            ],
            transaction,
        );
        expect(vi.mocked(ProductVariant.increment).mock.calls.map((c) => [c[1].by, (c[1].where as { id: number }).id])).toEqual([[3, 11]]);
        expect(recomputeProductAggregates).toHaveBeenCalledWith([1, 3], transaction);
        expect(Product.update).not.toHaveBeenCalled();
        expect(deactivateSoldOut).not.toHaveBeenCalled(); // returning stock never (de)activates
    });
});
