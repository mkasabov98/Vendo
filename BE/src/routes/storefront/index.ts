import { Router } from "express";
import productsRouter from "./products.routes";
import cartRouter from "./cart.routes";
import orderRouter from "./order.routes";
import addressRouter from "./address.routes";
import reviewRouter from "./review.routes";
import discountsRouter from "./discounts.routes";
import bannersRouter from "./banners.routes";

const router = Router();

router.use("/products", productsRouter);
router.use("/cart", cartRouter);
router.use("/order", orderRouter);
router.use("/address", addressRouter);
router.use("/review", reviewRouter);
router.use("/discounts", discountsRouter);
router.use("/banners", bannersRouter);

export default router;
