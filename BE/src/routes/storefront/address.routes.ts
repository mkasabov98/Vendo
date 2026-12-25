import { Router } from "express";
import { authenticate, requireRole } from "../../middlewares/authenticate.middleware";
import { validate } from "../../middlewares/validate.middleware";
import { UserRoles } from "../../enums/user-enums.enum";
import { addressIdParams, createAddressSchema, updateAddressSchema } from "../../validation/address.schemas";
import { createAddress, getAddresses, deleteAddress, updateAddress, setDefaultAddress } from "../../controllers/storefront/address.controller";

const router = Router();

// Customer-only router
router.use(authenticate, requireRole(UserRoles.User));

router.post("/", validate({ body: createAddressSchema }), createAddress);
router.get("/", getAddresses);
router.delete("/:addressId", validate({ params: addressIdParams }), deleteAddress);
router.patch("/:addressId/default", validate({ params: addressIdParams }), setDefaultAddress);
router.patch("/:addressId", validate({ params: addressIdParams, body: updateAddressSchema }), updateAddress);

export default router;
