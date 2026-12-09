import { Schema, model, type InferSchemaType } from "mongoose";

export const COUPON_PLATFORMS = ["website", "android_app", "ios_app"] as const;
export type CouponPlatform = (typeof COUPON_PLATFORMS)[number];

// Which part of a booking a coupon takes money off.
//   total   – the whole payable amount (fixed / percentage coupons, APP20)
//   pandit  – the pandit / puja fee only
//   samagri – the samagri charges only
export const COUPON_COMPONENTS = ["total", "pandit", "samagri"] as const;
export type CouponComponent = (typeof COUPON_COMPONENTS)[number];

const couponSchema = new Schema(
  {
    code: { type: String, required: true, unique: true, uppercase: true, trim: true },
    description: { type: String, trim: true },
    // "full" = 100% of the chosen component.
    type: { type: String, enum: ["percentage", "flat", "full"], required: true },
    value: { type: Number, default: 0, min: 0 },
    component: { type: String, enum: COUPON_COMPONENTS, default: "total" },
    minOrderValue: { type: Number, default: 0 },
    maxDiscount: { type: Number },
    applicableTo: { type: String, enum: ["all", "poojas", "products"], default: "all" },
    // Empty = every platform.
    platforms: { type: [String], enum: COUPON_PLATFORMS, default: [] },
    // Empty = every puja category.
    categories: { type: [Schema.Types.ObjectId], ref: "PoojaCategory", default: [] },
    firstBookingOnly: { type: Boolean, default: false },
    validFrom: { type: Date },
    validTo: { type: Date },
    usageLimit: { type: Number },
    perUserLimit: { type: Number },
    usedCount: { type: Number, default: 0 },
    // Held by bookings that are waiting for payment.
    reservedCount: { type: Number, default: 0 },
    status: { type: String, enum: ["active", "inactive"], default: "active" },
    // The app-download offer (APP20) is flagged so the website can promote it.
    isAppOffer: { type: Boolean, default: false },
    createdBy: { type: Schema.Types.ObjectId, ref: "AdminUser" },
  },
  { timestamps: true },
);

export type CouponDocument = InferSchemaType<typeof couponSchema>;
export const CouponModel = model("Coupon", couponSchema);
