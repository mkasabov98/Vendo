import { Router } from "express";
import { changePassword } from "../../controllers/shared/user.controller";
import { authenticate } from "../../middlewares/authenticate.middleware";
import { validate } from "../../middlewares/validate.middleware";
import { changePasswordSchema } from "../../validation/auth.schemas";

// Any logged-in user (customer or admin)
const router = Router();

router.patch("/password", authenticate, validate({ body: changePasswordSchema }), changePassword);

export default router;
