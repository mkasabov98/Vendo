import { z } from "zod";
import { idParams, nonEmptyString } from "./common.schemas";

const addressFields = {
    country: nonEmptyString(255),
    city: nonEmptyString(255),
    address: nonEmptyString(255),
};

// POST /app/address  (userId is never accepted from the client)
export const createAddressSchema = z.strictObject({
    ...addressFields,
    isDefault: z.boolean().optional(),
});

// PATCH /app/address/:addressId
export const updateAddressSchema = z
    .strictObject(addressFields)
    .partial()
    .refine((b) => Object.keys(b).length > 0, "At least one field must be provided");

export const addressIdParams = idParams("addressId");
