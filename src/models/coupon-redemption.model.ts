import { Schema, model, type InferSchemaType } from "mongoose";
import { COUPON_COMPONENTS, COUPON_PLATFORMS } from "./coupon.model.js";

// One row per booking that used a coupon. reserved → redeemed (payment done)
// or released (payment failed, booking cancelled or abandoned).
const couponRedemptionSchema = new Schema(
  {
    coupon: { type: Schema.Types.ObjectId, ref: "Coupon", required: true },
    couponCode: { type: String, required: true },
    customer: { type: Schema.Types.ObjectId, ref: "Customer", required: true },
    booking: { type: Schema.Types.ObjectId, ref: "Booking", required: true, unique: true },
    platform: { type: String, enum: COUPON_PLATFORMS, required: true },
    /** sha256 of the app's device id (app bookings only). */
    deviceHash: { type: String },
    component: { type: String, enum: COUPON_COMPONENTS, required: true },
    discountAmount: { type: Number, required: true, min: 0 },
    bookingAmount: { type: Number, required: true, min: 0 },
    status: { type: String, enum: ["reserved", "redeemed", "released"], required: true, default: "reserved" },
    reservedAt: { type: Date, default: Date.now },
    redeemedAt: { type: Date },
    releasedAt: { type: Date },
    releaseReason: { type: String },
  },
  { timestamps: true },
);

couponRedemptionSchema.index({ coupon: 1, status: 1 });
couponRedemptionSchema.index({ customer: 1, coupon: 1 });
couponRedemptionSchema.index({ deviceHash: 1, coupon: 1 }, { sparse: true });
couponRedemptionSchema.index({ status: 1, reservedAt: 1 });
couponRedemptionSchema.index({ redeemedAt: -1 });

export type CouponRedemptionDocument = InferSchemaType<typeof couponRedemptionSchema>;
export const CouponRedemptionModel = model("CouponRedemption", couponRedemptionSchema);

// How many times a customer is holding or has used a coupon. The unique index
// is what lets "one per user" hold when two requests arrive together.
const couponUserUsageSchema = new Schema(
  {
    coupon: { type: Schema.Types.ObjectId, ref: "Coupon", required: true },
    customer: { type: Schema.Types.ObjectId, ref: "Customer", required: true },
    count: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true },
);
couponUserUsageSchema.index({ coupon: 1, customer: 1 }, { unique: true });

export const CouponUserUsageModel = model("CouponUserUsage", couponUserUsageSchema);

// The same idea per phone: one device can't collect a coupon on behalf of many accounts.
const couponDeviceUsageSchema = new Schema(
  {
    coupon: { type: Schema.Types.ObjectId, ref: "Coupon", required: true },
    deviceHash: { type: String, required: true },
    count: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true },
);
couponDeviceUsageSchema.index({ coupon: 1, deviceHash: 1 }, { unique: true });

export const CouponDeviceUsageModel = model("CouponDeviceUsage", couponDeviceUsageSchema);
