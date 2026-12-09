import type { Request, Response } from "express";
import { z } from "zod";
import { asyncHandler } from "../../lib/async-handler.js";
import { sendSuccess } from "../../lib/api-response.js";
import { recordAuditLog } from "../../lib/audit.js";
import { COUPON_COMPONENTS, COUPON_PLATFORMS } from "../../models/coupon.model.js";
import {
  couponDashboard,
  createCoupon,
  deleteCoupon,
  exportRedemptionsCsv,
  generateCouponCode,
  getCouponById,
  listCoupons,
  listRedemptions,
  updateCoupon,
} from "./admin-coupons.service.js";

const optionalNumber = z.preprocess((v) => (v === "" || v === null ? undefined : v), z.number().min(0).optional());
const optionalDate = z.preprocess((v) => (v === "" || v === null ? undefined : v), z.coerce.date().optional());

const couponSchema = z.object({
  code: z.string().trim().min(3, "The code needs at least 3 characters").max(30).regex(/^[A-Za-z0-9_-]+$/, "Use letters, numbers, - or _ only"),
  description: z.string().trim().max(200).optional(),
  type: z.enum(["percentage", "flat", "full"]),
  value: z.number().min(0).optional(),
  component: z.enum(COUPON_COMPONENTS).optional(),
  minOrderValue: optionalNumber,
  maxDiscount: optionalNumber,
  applicableTo: z.enum(["all", "poojas", "products"]).optional(),
  platforms: z.array(z.enum(COUPON_PLATFORMS)).optional(),
  categories: z.array(z.string()).optional(),
  firstBookingOnly: z.boolean().optional(),
  validFrom: optionalDate,
  validTo: optionalDate,
  usageLimit: optionalNumber,
  perUserLimit: optionalNumber,
  status: z.enum(["active", "inactive"]).optional(),
  isAppOffer: z.boolean().optional(),
});

const redemptionQuery = z.object({
  page: z.coerce.number().optional(),
  limit: z.coerce.number().optional(),
  couponId: z.string().optional(),
  code: z.string().optional(),
  platform: z.enum(COUPON_PLATFORMS).optional(),
  status: z.enum(["reserved", "redeemed", "released"]).optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  search: z.string().optional(),
});

export const getCoupons = asyncHandler(async (_req: Request, res: Response) => {
  sendSuccess(res, await listCoupons());
});

export const getGeneratedCode = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, { code: await generateCouponCode(typeof req.query.prefix === "string" ? req.query.prefix : "PD") });
});

export const getCouponDashboard = asyncHandler(async (req: Request, res: Response) => {
  const { from, to } = redemptionQuery.pick({ from: true, to: true }).parse(req.query);
  sendSuccess(res, await couponDashboard({ from, to }));
});

export const getRedemptions = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await listRedemptions(redemptionQuery.parse(req.query)));
});

export const getRedemptionsCsv = asyncHandler(async (req: Request, res: Response) => {
  const csv = await exportRedemptionsCsv(redemptionQuery.parse(req.query));
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="coupon-redemptions-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send("﻿" + csv);
});

export const postCoupon = asyncHandler(async (req: Request, res: Response) => {
  const input = couponSchema.parse(req.body);
  const coupon = await createCoupon(input, req.admin!.id);
  await recordAuditLog(req, req.admin!, {
    action: "create",
    entityType: "Coupon",
    entityId: coupon._id.toString(),
    description: `Created coupon "${coupon.code}"`,
    after: coupon.toObject(),
  });
  sendSuccess(res, coupon, "Coupon created", 201);
});

export const patchCoupon = asyncHandler(async (req: Request, res: Response) => {
  const input = couponSchema.partial().parse(req.body);
  const before = (await getCouponById(req.params.id)).toObject();
  const coupon = await updateCoupon(req.params.id, input);
  await recordAuditLog(req, req.admin!, {
    action: "update",
    entityType: "Coupon",
    entityId: coupon._id.toString(),
    description: `Updated coupon "${coupon.code}"`,
    before,
    after: coupon.toObject(),
  });
  sendSuccess(res, coupon, "Coupon updated");
});

export const removeCoupon = asyncHandler(async (req: Request, res: Response) => {
  const coupon = await getCouponById(req.params.id);
  await deleteCoupon(req.params.id);
  await recordAuditLog(req, req.admin!, {
    action: "delete",
    entityType: "Coupon",
    entityId: req.params.id,
    description: `Deleted coupon "${coupon.code}"`,
    before: coupon.toObject(),
  });
  sendSuccess(res, null, "Coupon deleted");
});
