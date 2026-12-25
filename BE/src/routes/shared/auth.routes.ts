import { Router } from "express";
import { login, registerUser } from "../../controllers/shared/auth.controller";
import { validate } from "../../middlewares/validate.middleware";
import { loginSchema, registerSchema } from "../../validation/auth.schemas";
import { loginAccountLimiter, loginIpLimiter, registerIpLimiter } from "../../middlewares/rateLimit.middleware";

// Public router
const router = Router();

// Rate limits run first, so even malformed requests count against them.
router.post("/register", registerIpLimiter, validate({ body: registerSchema }), registerUser);
router.post("/login", loginIpLimiter, loginAccountLimiter, validate({ body: loginSchema }), login);

export default router;
