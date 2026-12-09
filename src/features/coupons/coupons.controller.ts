import type { Request, Response } from "express";
import { z } from "zod";
import { asyncHandler } from "../../lib/async-handler.js";
import { sendSuccess } from "../../lib/api-response.js";
import { resolveClientDevice, resolveClientPlatform } from "../../lib/client-platform.js";
import { validateCoupon } from "./coupons.service.js";
import { evaluateCoupon, hasPriorBooking, isAppOnlyLimited } from "./coupon-engine.js";
import { priceBooking } from "../bookings/bookings.service.js";
import { CouponModel } from "../../models/coupon.model.js";
import { CouponDeviceUsageModel, CouponUserUsageModel } from "../../models/coupon-redemption.model.js";
import { getOrCreateSettings } from "../settings/settings.service.js";

const validateSchema = z.object({ code: z.string().min(1), amount: z.number().min(0) });

/** Shop orders (kept as it was). */
export const postValidateCoupon = asyncHandler(async (req: Request, res: Response) => {
  const { code, amount } = validateSchema.parse(req.body);
  sendSuccess(res, await validateCoupon(code, amount));
});

const quoteSchema = z.object({
  code: z.string().trim().min(1, "Enter a coupon code").max(40),
  serviceType: z.enum(["pooja", "festival"]).optional(),
  poojaSlug: z.string().min(1),
  city: z.string().default(""),
  packageName: z.string().optional(),
  selectedSamagri: z.array(z.object({ name: z.string() })).optional(),
});

/** What a booking would cost with this coupon. The amounts come from the database, not from the browser. */
export const postQuoteCoupon = asyncHandler(async (req: Request, res: Response) => {
  const input = quoteSchema.parse(req.body);
  const priced = await priceBooking(input);
  const evaluation = await evaluateCoupon({
    code: input.code,
    platform: resolveClientPlatform(req),
    parts: { pandit: priced.packagePrice, samagri: priced.samagriCharges, fee: priced.platformFee },
    customerId: req.customer?.id,
    deviceHash: resolveClientDevice(req),
    categoryId: priced.categoryId,
  });
  sendSuccess(res, {
    code: evaluation.code,
    component: evaluation.component,
    discount: evaluation.discount,
    originalTotal: evaluation.originalTotal,
    finalTotal: evaluation.finalTotal,
    description: evaluation.description ?? null,
    breakdown: { panditCharges: priced.packagePrice, samagriCharges: priced.samagriCharges, bookingFee: priced.platformFee },
  });
});

/** The app-download offer, and whether the logged-in customer can still use it. */
export const getAppOffer = asyncHandler(async (req: Request, res: Response) => {
  const settings = await getOrCreateSettings();
  const coupon = await CouponModel.findOne({ isAppOffer: true, status: "active" }).sort({ createdAt: 1 });
  const now = new Date();
  const live = coupon && (!coupon.validFrom || now >= coupon.validFrom) && (!coupon.validTo || now <= coupon.validTo);
  let eligible: boolean | null = null;
  let reason: string | null = null;
  const platform = resolveClientPlatform(req);
  const deviceHash = resolveClientDevice(req);
  if (live && req.customer) {
    const used = await CouponUserUsageModel.findOne({ coupon: coupon._id, customer: req.customer.id });
    if (used && used.count >= (coupon.perUserLimit ?? 1)) [eligible, reason] = [false, "You have already used this offer"];
    else if (coupon.firstBookingOnly && (await hasPriorBooking(req.customer.id))) [eligible, reason] = [false, "This offer is for your first booking"];
    else if (isAppOnlyLimited(coupon) && deviceHash && ((await CouponDeviceUsageModel.findOne({ coupon: coupon._id, deviceHash }))?.count ?? 0) >= (coupon.perUserLimit ?? 1)) [eligible, reason] = [false, "This offer has already been used on this device"];
    else eligible = true;
  }
  // `eligible` is about the customer; `usableHere` is about where they are booking right now.
  const usableHere = Boolean(live && (!coupon.platforms.length || coupon.platforms.includes(platform)));
  sendSuccess(res, {
    available: Boolean(live),
    code: live ? coupon.code : null,
    discount: live ? { type: coupon.type, value: coupon.value, component: coupon.component } : null,
    platforms: live ? coupon.platforms : [],
    eligible,
    reason,
    usableHere,
    promo: settings.appPromo,
    stores: { android: settings.app?.android?.storeUrl ?? "", ios: settings.app?.ios?.storeUrl ?? "" },
  });
});
