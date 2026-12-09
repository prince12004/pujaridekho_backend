import { Types } from "mongoose";
import { ApiError } from "../../lib/api-error.js";
import { BookingModel } from "../../models/booking.model.js";
import { CouponModel, type CouponComponent, type CouponPlatform } from "../../models/coupon.model.js";
import { CouponDeviceUsageModel, CouponRedemptionModel, CouponUserUsageModel } from "../../models/coupon-redemption.model.js";

// A booking that is waiting for payment holds its coupon this long.
export const RESERVATION_MINUTES = 30;

const PLATFORM_LABEL: Record<CouponPlatform, string> = { website: "the website", android_app: "the Android app", ios_app: "the iOS app" };

export interface BookingParts {
  /** Pandit / puja fee. */
  pandit: number;
  samagri: number;
  /** The ₹ booking fee that is always charged. */
  fee: number;
}

export interface CouponEvaluation {
  couponId: Types.ObjectId;
  code: string;
  component: CouponComponent;
  discount: number;
  /** Payable before / after the coupon. */
  originalTotal: number;
  finalTotal: number;
  description?: string;
}

/** App-only coupon with a per-customer limit: it is limited per device as well. */
export const isAppOnlyLimited = (c: { perUserLimit?: number | null; platforms: string[] }) =>
  Boolean(c.perUserLimit) && c.platforms.length > 0 && !c.platforms.includes("website");

const total = (p: BookingParts) => p.pandit + p.samagri + p.fee;

/** Free up reservations whose booking never got paid. */
export async function releaseExpiredReservations(couponId?: Types.ObjectId) {
  const cutoff = new Date(Date.now() - RESERVATION_MINUTES * 60_000);
  const stale = await CouponRedemptionModel.find({ status: "reserved", reservedAt: { $lt: cutoff }, ...(couponId ? { coupon: couponId } : {}) }).limit(200);
  for (const row of stale) await releaseRedemption(row._id, "expired");
}

/** Does this customer already have an earlier successful booking? */
export async function hasPriorBooking(customerId: string, excludeBookingId?: string) {
  const filter: Record<string, unknown> = {
    customer: customerId,
    $or: [{ paymentStatus: { $in: ["paid", "partially_paid"] } }, { status: { $nin: ["pending_payment", "cancelled", "refunded"] } }],
  };
  if (excludeBookingId) filter._id = { $ne: excludeBookingId };
  return Boolean(await BookingModel.exists(filter));
}

/**
 * Works out the discount for a code. Read-only: it never uses up the coupon.
 * Throws a clear, customer-facing error when the coupon can't be used.
 */
export async function evaluateCoupon(input: {
  code: string;
  platform: CouponPlatform;
  parts: BookingParts;
  customerId?: string;
  /** Hashed device id, present only for a verified app request. */
  deviceHash?: string | null;
  categoryId?: string | null;
  excludeBookingId?: string;
}): Promise<CouponEvaluation> {
  const code = input.code.trim().toUpperCase();
  if (!code) throw ApiError.badRequest("Enter a coupon code");
  const coupon = await CouponModel.findOne({ code });
  if (!coupon || coupon.applicableTo === "products") throw ApiError.badRequest("This coupon code is not valid");
  if (coupon.status !== "active") throw ApiError.badRequest("This coupon is not active");

  const now = new Date();
  if (coupon.validFrom && now < coupon.validFrom) throw ApiError.badRequest("This coupon is not active yet");
  if (coupon.validTo && now > coupon.validTo) throw ApiError.badRequest("This coupon has expired");

  if (coupon.platforms.length && !coupon.platforms.includes(input.platform)) {
    const where = coupon.platforms.map((p) => PLATFORM_LABEL[p as CouponPlatform]).join(" or ");
    throw ApiError.badRequest(`This coupon can only be used on ${where}`);
  }
  if (coupon.categories.length && !(input.categoryId && coupon.categories.some((c) => String(c) === input.categoryId))) {
    throw ApiError.badRequest("This coupon is not valid for this puja");
  }

  const originalTotal = total(input.parts);
  if (originalTotal < coupon.minOrderValue) throw ApiError.badRequest(`This coupon needs a booking of at least ₹${coupon.minOrderValue.toLocaleString("en-IN")}`);

  // Rules that depend on who is asking.
  if ((coupon.firstBookingOnly || coupon.perUserLimit) && !input.customerId) throw ApiError.unauthorized("Please log in to use this coupon");
  if (coupon.firstBookingOnly && (await hasPriorBooking(input.customerId!, input.excludeBookingId))) {
    throw ApiError.badRequest("This coupon is only for your first booking");
  }

  await releaseExpiredReservations(coupon._id);
  const fresh = (await CouponModel.findById(coupon._id, "usedCount reservedCount"))!;
  if (coupon.usageLimit && fresh.usedCount + fresh.reservedCount >= coupon.usageLimit) throw ApiError.badRequest("This coupon has reached its usage limit");
  if (coupon.perUserLimit && input.customerId) {
    const mine = await CouponUserUsageModel.findOne({ coupon: coupon._id, customer: input.customerId });
    if ((mine?.count ?? 0) >= coupon.perUserLimit) {
      throw ApiError.badRequest(coupon.perUserLimit === 1 ? "You have already used this coupon" : "You have used this coupon the maximum number of times");
    }
  }

  // A coupon meant only for the app is also limited per phone, so one device can't
  // be used to claim it again under another mobile number.
  if (isAppOnlyLimited(coupon)) {
    if (!input.deviceHash) throw ApiError.badRequest("Please update the PujariDekho app to use this coupon");
    const device = await CouponDeviceUsageModel.findOne({ coupon: coupon._id, deviceHash: input.deviceHash });
    if ((device?.count ?? 0) >= (coupon.perUserLimit ?? 1)) throw ApiError.badRequest("This coupon has already been used on this device");
  }

  const base = coupon.component === "pandit" ? input.parts.pandit : coupon.component === "samagri" ? input.parts.samagri : originalTotal;
  if (base <= 0) {
    throw ApiError.badRequest(coupon.component === "samagri" ? "There are no samagri charges on this booking for the coupon to cover" : "This coupon doesn't apply to this booking");
  }
  let discount = coupon.type === "full" ? base : coupon.type === "percentage" ? (base * coupon.value) / 100 : coupon.value;
  if (coupon.maxDiscount) discount = Math.min(discount, coupon.maxDiscount);
  discount = Math.round(Math.min(discount, base));
  if (discount <= 0) throw ApiError.badRequest("This coupon doesn't apply to this booking");

  return {
    couponId: coupon._id,
    code: coupon.code,
    component: coupon.component,
    discount,
    originalTotal,
    finalTotal: originalTotal - discount,
    description: coupon.description ?? undefined,
  };
}

/**
 * Holds the coupon for a booking waiting for payment. The checks are atomic, so
 * two requests arriving together can't both take the last use.
 */
export async function reserveCoupon(input: { evaluation: CouponEvaluation; bookingId: Types.ObjectId; customerId: string; platform: CouponPlatform; deviceHash?: string | null }) {
  const { evaluation: e } = input;
  const coupon = (await CouponModel.findById(e.couponId))!;

  const overall = await CouponModel.updateOne(
    { _id: coupon._id, ...(coupon.usageLimit ? { $expr: { $lt: [{ $add: ["$usedCount", "$reservedCount"] }, coupon.usageLimit] } } : {}) },
    { $inc: { reservedCount: 1 } },
  );
  if (!overall.modifiedCount) throw ApiError.badRequest("This coupon has reached its usage limit");

  const undo = () => CouponModel.updateOne({ _id: coupon._id, reservedCount: { $gt: 0 } }, { $inc: { reservedCount: -1 } });

  if (coupon.perUserLimit) {
    try {
      // If the customer is already at the limit this "upsert" collides with their
      // existing row on the unique index, which is how the limit is enforced.
      await CouponUserUsageModel.updateOne({ coupon: coupon._id, customer: input.customerId, count: { $lt: coupon.perUserLimit } }, { $inc: { count: 1 } }, { upsert: true });
    } catch (err) {
      await undo();
      if ((err as { code?: number }).code === 11000) throw ApiError.badRequest("You have already used this coupon");
      throw err;
    }
  }

  const deviceLimited = Boolean(input.deviceHash && isAppOnlyLimited(coupon));
  const undoUser = async () => {
    if (coupon.perUserLimit) await CouponUserUsageModel.updateOne({ coupon: coupon._id, customer: input.customerId, count: { $gt: 0 } }, { $inc: { count: -1 } });
  };
  if (deviceLimited) {
    try {
      await CouponDeviceUsageModel.updateOne({ coupon: coupon._id, deviceHash: input.deviceHash!, count: { $lt: coupon.perUserLimit! } }, { $inc: { count: 1 } }, { upsert: true });
    } catch (err) {
      await undo();
      await undoUser();
      if ((err as { code?: number }).code === 11000) throw ApiError.badRequest("This coupon has already been used on this device");
      throw err;
    }
  }

  try {
    await CouponRedemptionModel.create({
      coupon: coupon._id,
      couponCode: coupon.code,
      customer: input.customerId,
      booking: input.bookingId,
      platform: input.platform,
      deviceHash: deviceLimited ? input.deviceHash : undefined,
      component: e.component,
      discountAmount: e.discount,
      bookingAmount: e.originalTotal,
      status: "reserved",
    });
  } catch (err) {
    await undo();
    await undoUser();
    if (deviceLimited) await CouponDeviceUsageModel.updateOne({ coupon: coupon._id, deviceHash: input.deviceHash!, count: { $gt: 0 } }, { $inc: { count: -1 } });
    throw err;
  }
}

/** Payment succeeded: the coupon is now used. Safe to call more than once. */
export async function redeemCouponForBooking(bookingId: Types.ObjectId | string) {
  const row = await CouponRedemptionModel.findOne({ booking: bookingId });
  if (!row || row.status === "redeemed") return;
  const wasReserved = row.status === "reserved";
  const claimed = await CouponRedemptionModel.updateOne({ _id: row._id, status: row.status }, { $set: { status: "redeemed", redeemedAt: new Date() }, $unset: { releasedAt: 1, releaseReason: 1 } });
  if (!claimed.modifiedCount) return;
  // A payment that arrives after the hold was released still honours the price the customer paid.
  await CouponModel.updateOne({ _id: row.coupon }, { $inc: { usedCount: 1, ...(wasReserved ? { reservedCount: -1 } : {}) } });
  if (!wasReserved) {
    await CouponUserUsageModel.updateOne({ coupon: row.coupon, customer: row.customer }, { $inc: { count: 1 } }, { upsert: true });
    if (row.deviceHash) await CouponDeviceUsageModel.updateOne({ coupon: row.coupon, deviceHash: row.deviceHash }, { $inc: { count: 1 } }, { upsert: true });
  }
}

async function releaseRedemption(id: Types.ObjectId, reason: string) {
  const row = await CouponRedemptionModel.findOneAndUpdate({ _id: id, status: "reserved" }, { $set: { status: "released", releasedAt: new Date(), releaseReason: reason } });
  if (!row) return;
  await CouponModel.updateOne({ _id: row.coupon, reservedCount: { $gt: 0 } }, { $inc: { reservedCount: -1 } });
  await CouponUserUsageModel.updateOne({ coupon: row.coupon, customer: row.customer, count: { $gt: 0 } }, { $inc: { count: -1 } });
  if (row.deviceHash) await CouponDeviceUsageModel.updateOne({ coupon: row.coupon, deviceHash: row.deviceHash, count: { $gt: 0 } }, { $inc: { count: -1 } });
}

/** Payment failed, or the booking was cancelled / deleted before it was paid. */
export async function releaseCouponForBooking(bookingId: Types.ObjectId | string, reason: string) {
  const row = await CouponRedemptionModel.findOne({ booking: bookingId, status: "reserved" });
  if (row) await releaseRedemption(row._id, reason);
}

/** A booking removed for good takes its redemption record with it (a used one is kept as history). */
export async function dropRedemptionForDeletedBooking(bookingId: Types.ObjectId | string) {
  await releaseCouponForBooking(bookingId, "booking_deleted");
}
