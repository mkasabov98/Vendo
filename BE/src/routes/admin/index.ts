import { Router } from "express";
import { authenticate, requireRole } from "../../middlewares/authenticate.middleware";
import { validate } from "../../middlewares/validate.middleware";
import { UserRoles } from "../../enums/user-enums.enum";
import { registerAdmin } from "../../controllers/admin/admin-users.controller";
import { registerSchema } from "../../validation/auth.schemas";
import productsRouter from "./admin-products.routes";
import ordersRouter from "./admin-orders.routes";
import categoriesRouter from "./admin-categories.routes";
import analyticsRouter from "./admin-analytics.routes";
import dashboardRouter from "./admin-dashboard.routes";
import usersRouter from "./admin-users.routes";
import promotionsRouter from "./admin-promotions.routes";
import bannersRouter from "./admin-banners.routes";

const router = Router();

// Every route below (present and future) requires a valid token AND the Admin role.
router.use(authenticate, requireRole(UserRoles.Admin));

router.post("/register", validate({ body: registerSchema }), registerAdmin);
router.use("/products", productsRouter);
router.use("/orders", ordersRouter);
router.use("/categories", categoriesRouter);
router.use("/analytics", analyticsRouter);
router.use("/dashboard", dashboardRouter);
router.use("/users", usersRouter);
router.use("/promotions", promotionsRouter);
router.use("/banners", bannersRouter);

export default router;
