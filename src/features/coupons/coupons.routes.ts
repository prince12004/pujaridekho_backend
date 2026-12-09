import { Router } from "express";
import { attachCustomerIfPresent } from "../../middlewares/customer-auth.js";
import { simpleRateLimit } from "../../middlewares/simple-rate-limit.js";
import { getAppOffer, postQuoteCoupon, postValidateCoupon } from "./coupons.controller.js";

export const couponsRouter = Router();

couponsRouter.post("/validate", postValidateCoupon);
// Guessing codes is the thing to stop: 20 tries a minute per customer / address.
couponsRouter.post("/quote", attachCustomerIfPresent, simpleRateLimit(20, 60_000), postQuoteCoupon);
couponsRouter.get("/app-offer", attachCustomerIfPresent, getAppOffer);
