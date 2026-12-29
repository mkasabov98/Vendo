import { Op } from "sequelize";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Product } from "../../models/product.model";
import { deactivateSoldOut } from "./aggregates";

afterEach(() => vi.restoreAllMocks());

describe("deactivateSoldOut", () => {
    it("makes active products with stock 0 inactive and returns them", async () => {
        const findAll = vi.spyOn(Product, "findAll").mockResolvedValue([{ id: 3, name: "Mug" }] as never);
        const update = vi.spyOn(Product, "update").mockResolvedValue([1] as never);
        const t = {} as never;
        expect(await deactivateSoldOut([3, 1, 3], t)).toEqual([{ id: 3, name: "Mug" }]);
        expect(findAll.mock.calls[0][0]).toMatchObject({ where: { id: { [Op.in]: [3, 1] }, isActive: true, stock: 0 }, transaction: t });
        expect(update).toHaveBeenCalledWith({ isActive: false }, { where: { id: { [Op.in]: [3] } }, transaction: t });
    });

    it("does nothing when none sold out, or for no products", async () => {
        const findAll = vi.spyOn(Product, "findAll").mockResolvedValue([] as never);
        const update = vi.spyOn(Product, "update");
        expect(await deactivateSoldOut([1])).toEqual([]);
        expect(update).not.toHaveBeenCalled();
        findAll.mockClear();
        expect(await deactivateSoldOut([])).toEqual([]);
        expect(findAll).not.toHaveBeenCalled();
    });
});
