import { isValidObjectId } from "mongoose";
import { randomInt } from "node:crypto";
import { ApiError } from "../../lib/api-error.js";
import { istDateRange } from "../../lib/ist-range.js";
import { BookingModel } from "../../models/booking.model.js";
import { CouponModel } from "../../models/coupon.model.js";
import { CouponRedemptionModel, CouponUserUsageModel } from "../../models/coupon-redemption.model.js";

export async function listCoupons() {
  return CouponModel.find().sort({ createdAt: -1 });
}

export async function getCouponById(id: string) {
  const coupon = isValidObjectId(id) ? await CouponModel.findById(id) : null;
  if (!coupon) throw ApiError.notFound("Coupon not found");
  return coupon;
}

// No 0/O or 1/I, so a code read out over the phone isn't mistaken.
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export async function generateCouponCode(prefix = "PD") {
  for (let i = 0; i < 20; i++) {
    const code = `${prefix.toUpperCase().replace(/[^A-Z0-9]/g, "")}${Array.from({ length: 6 }, () => CODE_CHARS[randomInt(CODE_CHARS.length)]).join("")}`;
    if (!(await CouponModel.exists({ code }))) return code;
  }
  throw ApiError.internal("Could not generate a unique code, please try again");
}

function checkRules(input: Record<string, unknown>) {
  if (input.type === "percentage" && (Number(input.value) <= 0 || Number(input.value) > 100)) throw ApiError.badRequest("A percentage discount must be between 1 and 100");
  if (input.type === "flat" && !(Number(input.value) > 0)) throw ApiError.badRequest("Enter the discount amount");
  if (input.validFrom && input.validTo && new Date(input.validTo as string) < new Date(input.validFrom as string)) throw ApiError.badRequest("The expiry date is before the start date");
}

export async function createCoupon(input: Record<string, unknown>, adminId?: string) {
  checkRules(input);
  const code = String(input.code).toUpperCase();
  if (await CouponModel.exists({ code })) throw ApiError.conflict("A coupon with this code already exists");
  if (input.isAppOffer) await CouponModel.updateMany({ isAppOffer: true }, { $set: { isAppOffer: false } });
  return CouponModel.create({ ...input, code, createdBy: adminId });
}

export async function updateCoupon(id: string, input: Record<string, unknown>) {
  const coupon = await getCouponById(id);
  const merged = { ...coupon.toObject(), ...input };
  checkRules(merged);
  if (input.code && String(input.code).toUpperCase() !== coupon.code) {
    if (await CouponModel.exists({ code: String(input.code).toUpperCase(), _id: { $ne: coupon._id } })) throw ApiError.conflict("A coupon with this code already exists");
  }
  // The shop's coupon list and the app-offer promotion each look at one coupon.
  if (input.isAppOffer) await CouponModel.updateMany({ _id: { $ne: coupon._id }, isAppOffer: true }, { $set: { isAppOffer: false } });
  Object.assign(coupon, input);
  if (input.code) coupon.code = String(input.code).toUpperCase();
  await coupon.save();
  return coupon;
}

/** A coupon that has been used stays, as history: deactivate it instead. */
export async function deleteCoupon(id: string) {
  const coupon = await getCouponById(id);
  const used = await CouponRedemptionModel.countDocuments({ coupon: coupon._id });
  if (used || coupon.usedCount > 0) throw ApiError.conflict(`"${coupon.code}" has been used ${used || coupon.usedCount} time(s), so it is kept for the records. Deactivate it instead.`);
  await CouponUserUsageModel.deleteMany({ coupon: coupon._id });
  await coupon.deleteOne();
}

export interface RedemptionQuery {
  page?: number;
  limit?: number;
  couponId?: string;
  code?: string;
  platform?: string;
  status?: string;
  from?: string;
  to?: string;
  search?: string;
}

function redemptionFilter(q: RedemptionQuery) {
  const filter: Record<string, unknown> = {};
  if (q.couponId && isValidObjectId(q.couponId)) filter.coupon = q.couponId;
  if (q.code) filter.couponCode = q.code.toUpperCase();
  if (q.platform) filter.platform = q.platform;
  if (q.status) filter.status = q.status;
  const range = istDateRange(q.from, q.to);
  if (range) filter.createdAt = range;
  return filter;
}

async function withDetails(rows: Array<Record<string, any>>) { // eslint-disable-line @typescript-eslint/no-explicit-any
  const bookings = await BookingModel.find({ _id: { $in: rows.map((r) => r.booking) } }, "bookingId customerSnapshot paymentStatus status pricing.finalAmount").lean();
  const byId = new Map(bookings.map((b) => [String(b._id), b]));
  return rows.map((r) => {
    const b = byId.get(String(r.booking));
    return {
      _id: String(r._id),
      couponCode: r.couponCode,
      status: r.status,
      platform: r.platform,
      component: r.component,
      discountAmount: r.discountAmount,
      bookingAmount: r.bookingAmount,
      createdAt: r.createdAt,
      redeemedAt: r.redeemedAt ?? null,
      booking: String(r.booking),
      bookingId: b?.bookingId ?? null,
      customerName: b?.customerSnapshot?.name ?? null,
      customerMobile: b?.customerSnapshot?.mobile ?? null,
      bookingStatus: b?.status ?? null,
      paymentStatus: b?.paymentStatus ?? null,
      payable: b?.pricing?.finalAmount ?? null,
    };
  });
}

export async function listRedemptions(q: RedemptionQuery) {
  const page = q.page && q.page > 0 ? q.page : 1;
  const limit = Math.min(q.limit && q.limit > 0 ? q.limit : 20, 200);
  let filter = redemptionFilter(q);
  const search = q.search?.trim();
  if (search) {
    const text = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const matches = await BookingModel.find({ $or: [{ bookingId: { $regex: text, $options: "i" } }, { "customerSnapshot.name": { $regex: text, $options: "i" } }, { "customerSnapshot.mobile": { $regex: text } }] }, "_id").limit(500).lean();
    filter = { ...filter, booking: { $in: matches.map((m) => m._id) } };
  }
  const [rows, total] = await Promise.all([
    CouponRedemptionModel.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    CouponRedemptionModel.countDocuments(filter),
  ]);
  return { items: await withDetails(rows), total, page, limit, totalPages: Math.ceil(total / limit) };
}

export async function exportRedemptionsCsv(q: RedemptionQuery) {
  const rows = await CouponRedemptionModel.find(redemptionFilter(q)).sort({ createdAt: -1 }).limit(20000).lean();
  const items = await withDetails(rows);
  const esc = (v: unknown) => {
    let text = v == null ? "" : String(v);
    if (/^[=+\-@]/.test(text)) text = `'${text}`; // stops spreadsheet formulas
    return `"${text.replace(/"/g, '""')}"`;
  };
  const head = ["Customer", "Mobile", "Coupon", "Booking ID", "Platform", "Discount", "Booking amount", "Date", "Redemption", "Booking status", "Payment"];
  const lines = items.map((i) => [i.customerName, i.customerMobile, i.couponCode, i.bookingId, i.platform, i.discountAmount, i.bookingAmount, new Date(i.createdAt).toISOString().slice(0, 10), i.status, i.bookingStatus, i.paymentStatus].map(esc).join(","));
  return [head.map(esc).join(","), ...lines].join("\r\n");
}

/** Numbers for the coupon dashboard and the app-offer analytics. */
export async function couponDashboard(q: { from?: string; to?: string }) {
  const range = istDateRange(q.from, q.to);
  const dated = range ? { createdAt: range } : {};
  const now = new Date();
  const [totalCoupons, activeCoupons, expiredCoupons, appOffer] = await Promise.all([
    CouponModel.countDocuments(),
    CouponModel.countDocuments({ status: "active", $or: [{ validTo: null }, { validTo: { $exists: false } }, { validTo: { $gte: now } }] }),
    CouponModel.countDocuments({ validTo: { $lt: now } }),
    CouponModel.findOne({ isAppOffer: true }).lean(),
  ]);
  const used = { status: "redeemed", ...dated };
  const [totals, byPlatform, byCoupon] = await Promise.all([
    CouponRedemptionModel.aggregate([{ $match: used }, { $group: { _id: null, redemptions: { $sum: 1 }, discount: { $sum: "$discountAmount" } } }]),
    CouponRedemptionModel.aggregate([{ $match: used }, { $group: { _id: "$platform", redemptions: { $sum: 1 }, discount: { $sum: "$discountAmount" } } }]),
    CouponRedemptionModel.aggregate([{ $match: used }, { $group: { _id: "$couponCode", redemptions: { $sum: 1 }, discount: { $sum: "$discountAmount" } } }, { $sort: { redemptions: -1 } }, { $limit: 10 }]),
  ]);
  const platform = (p: string) => byPlatform.find((x) => x._id === p) ?? { redemptions: 0, discount: 0 };

  // App offer: how the app is doing against the website.
  const bookingDated = range ? { createdAt: range } : {};
  const paid = { paymentStatus: { $in: ["paid", "partially_paid"] }, status: { $ne: "cancelled" } };
  const [appBookings, byBookingPlatform, appRegistrations, appRevenue] = await Promise.all([
    BookingModel.countDocuments({ bookingPlatform: { $in: ["android_app", "ios_app"] }, ...bookingDated }),
    BookingModel.aggregate([{ $match: { ...paid, ...bookingDated } }, { $group: { _id: "$bookingPlatform", bookings: { $sum: 1 }, revenue: { $sum: "$pricing.finalAmount" } } }]),
    BookingModel.distinct("customer", { bookingPlatform: { $in: ["android_app", "ios_app"] }, ...bookingDated }).then((c) => c.length),
    BookingModel.aggregate([{ $match: { ...paid, bookingPlatform: { $in: ["android_app", "ios_app"] }, ...bookingDated } }, { $group: { _id: null, revenue: { $sum: "$pricing.finalAmount" } } }]),
  ]);
  const offerRedemptions = appOffer ? await CouponRedemptionModel.countDocuments({ coupon: appOffer._id, status: "redeemed", ...dated }) : 0;
  const bp = (p: string) => byBookingPlatform.find((x) => x._id === p) ?? { bookings: 0, revenue: 0 };
  const paidAppBookings = bp("android_app").bookings + bp("ios_app").bookings;

  return {
    coupons: { total: totalCoupons, active: activeCoupons, expired: expiredCoupons },
    redemptions: { total: totals[0]?.redemptions ?? 0, discountGiven: totals[0]?.discount ?? 0 },
    byPlatform: { website: platform("website"), android: platform("android_app"), ios: platform("ios_app") },
    topCoupons: byCoupon.map((c) => ({ code: c._id as string, redemptions: c.redemptions as number, discount: c.discount as number })),
    appOffer: {
      code: appOffer?.code ?? null,
      discountValue: appOffer?.value ?? null,
      redemptions: offerRedemptions,
      appCustomersWhoBooked: appRegistrations,
      appBookings,
      paidAppBookings,
      appRevenue: appRevenue[0]?.revenue ?? 0,
      androidBookings: bp("android_app").bookings,
      iosBookings: bp("ios_app").bookings,
      websiteBookings: bp("website").bookings,
      // Of the paid app bookings, how many used the offer.
      conversionRate: paidAppBookings ? Math.round((offerRedemptions / paidAppBookings) * 1000) / 10 : 0,
    },
  };
}
