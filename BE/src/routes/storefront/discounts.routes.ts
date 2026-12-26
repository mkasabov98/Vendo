import { Router } from "express";
import { authenticate, requireRole } from "../../middlewares/authenticate.middleware";
import { UserRoles } from "../../enums/user-enums.enum";
import { getMyDiscounts } from "../../controllers/storefront/discounts.controller";

const router = Router();

// Customer-only router
router.use(authenticate, requireRole(UserRoles.User));

router.get("/", getMyDiscounts);

export default router;
