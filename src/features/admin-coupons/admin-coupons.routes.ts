import { Router } from "express";
import { requireAdminAuth, requirePermission } from "../../middlewares/admin-auth.js";
import { PERMISSIONS } from "../../lib/permissions.js";
import {
  getCouponDashboard,
  getCoupons,
  getGeneratedCode,
  getRedemptions,
  getRedemptionsCsv,
  patchCoupon,
  postCoupon,
  removeCoupon,
} from "./admin-coupons.controller.js";

export const adminCouponsRouter = Router();

adminCouponsRouter.use(requireAdminAuth, requirePermission(PERMISSIONS.COUPONS_MANAGE));

adminCouponsRouter.get("/", getCoupons);
adminCouponsRouter.get("/generate-code", getGeneratedCode);
adminCouponsRouter.get("/dashboard", getCouponDashboard);
adminCouponsRouter.get("/redemptions", getRedemptions);
adminCouponsRouter.get("/redemptions/export", getRedemptionsCsv);
adminCouponsRouter.post("/", postCoupon);
adminCouponsRouter.patch("/:id", patchCoupon);
adminCouponsRouter.delete("/:id", removeCoupon);
