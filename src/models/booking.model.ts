import { Schema, model, type InferSchemaType } from "mongoose";

export const BOOKING_STATUSES = [
  "pending_payment",
  "payment_received",
  "booking_confirmed",
  "pandit_assignment_pending",
  "pandit_assigned",
  "pandit_accepted",
  "pandit_on_the_way",
  "pooja_started",
  "pooja_completed",
  "closed",
  "cancelled",
  "refund_requested",
  "refunded",
  "rescheduled",
] as const;

export const BOOKING_SERVICE_TYPES = ["pooja", "pandit", "festival", "consultation", "other"] as const;
export const BOOKING_CHANNELS = ["online", "offline"] as const;
export const BOOKING_SOURCES = [
  "website",
  "phone",
  "whatsapp",
  "walk_in",
  "admin",
  "referral",
  "repeat_customer",
  "other",
] as const;
export const PAYMENT_METHODS = ["payu", "razorpay", "cash", "upi", "bank_transfer", "card", "other"] as const;
export const PAYMENT_STATUSES = ["unpaid", "partially_paid", "paid", "refunded"] as const;

const customerSnapshotSchema = new Schema(
  {
    name: String,
    mobile: String,
    email: String,
  },
  { _id: false },
);

const packageSnapshotSchema = new Schema(
  {
    name: String,
    price: Number,
    salePrice: Number,
    samagriIncluded: Boolean,
    dakshinaIncluded: Boolean,
  },
  { _id: false },
);

// The pujas of an admin-created (offline) booking: one entry per selected puja, with its own
// package, quantity and price. `pooja` / `package` on the booking mirror the first entry and
// pricing.packagePrice is the sum of the subtotals, so everything that reads those still works.
const pujaItemSchema = new Schema({
  // Empty for an "Other" puja the admin typed by hand; `name` then holds what was typed.
  pooja: { type: Schema.Types.ObjectId, ref: "Pooja" },
  // Snapshots, so the booking still reads correctly if the puja or package is later renamed.
  name: { type: String, required: true },
  packageName: { type: String },
  quantity: { type: Number, required: true, min: 1, max: 99, default: 1 },
  unitPrice: { type: Number, required: true, min: 0 },
  // The catalogue price at booking time (differs from unitPrice when the admin agreed another price).
  listPrice: { type: Number, min: 0 },
  subtotal: { type: Number, required: true, min: 0 },
});

const selectedSamagriSchema = new Schema(
  {
    name: { type: String, required: true },
    price: { type: Number, required: true, min: 0 },
  },
  { _id: false },
);

const pricingSchema = new Schema(
  {
    packagePrice: { type: Number, default: 0 },
    samagriCharges: { type: Number, default: 0 },
    additionalCharges: { type: Number, default: 0 },
    discount: { type: Number, default: 0 },
    couponCode: { type: String },
    // Money the coupon took off, and which part of the booking it came off.
    couponDiscount: { type: Number, default: 0 },
    discountComponent: { type: String, enum: ["total", "pandit", "samagri"] },
    customDiscount: { type: Number, default: 0 },
    marketPrice: { type: Number },
    finalAmount: { type: Number, default: 0 },
    advanceAmount: { type: Number, default: 0 },
    remainingAmount: { type: Number, default: 0 },
    priceChangedBy: { type: Schema.Types.ObjectId, ref: "AdminUser" },
    priceChangeReason: { type: String },
    // Set by the CRM's own collection tracking (cash/UPI collected by the
    // pandit or over the phone) — independent of `payments[]`, which only
    // records actual PayU gateway transactions made on the website itself.
    tokenStatus: { type: String, enum: ["pending", "received"], default: "pending" },
    totalAmountStatus: { type: String, enum: ["pending", "received"], default: "pending" },
    transactionId: { type: String, default: null },
  },
  { _id: false },
);

const paymentRecordSchema = new Schema(
  {
    amount: { type: Number, required: true, min: 0 },
    method: { type: String, enum: PAYMENT_METHODS, required: true },
    status: { type: String, enum: ["pending", "success", "failed"], default: "pending" },
    transactionRef: { type: String },
    notes: { type: String },
    recordedBy: { type: Schema.Types.ObjectId, ref: "AdminUser" },
    recordedAt: { type: Date, default: Date.now },
  },
  { _id: false },
);

// Every hand-off to the payment gateway, kept apart from `payments[]` (which
// only holds money actually received/recorded and drives paymentStatus).
// "initiated" = customer was sent to PayU and no callback has come back yet,
// which is what the admin panel shows as "Pending".
export const PAYMENT_ATTEMPT_STATUSES = ["initiated", "success", "failed"] as const;

const paymentAttemptSchema = new Schema(
  {
    txnid: { type: String, required: true },
    gateway: { type: String, default: "payu" },
    amount: { type: Number, required: true, min: 0 },
    status: { type: String, enum: PAYMENT_ATTEMPT_STATUSES, default: "initiated" },
    gatewayRef: { type: String },
    initiatedAt: { type: Date, default: Date.now },
    completedAt: { type: Date },
  },
  { _id: false },
);

const referralSchema = new Schema(
  {
    referredBy: { type: String },
    referralCode: { type: String },
    notes: { type: String },
  },
  { _id: false },
);

const internalNoteSchema = new Schema(
  {
    note: { type: String, required: true },
    addedBy: { type: Schema.Types.ObjectId, ref: "AdminUser" },
    addedAt: { type: Date, default: Date.now },
  },
  { _id: false },
);

const timelineEventSchema = new Schema(
  {
    status: { type: String },
    note: { type: String },
    changedBy: { type: Schema.Types.ObjectId, ref: "AdminUser" },
    changedAt: { type: Date, default: Date.now },
  },
  { _id: false },
);

export const PANDIT_EXECUTION_PAYMENT_METHODS = ["cash", "online"] as const;
export const PANDIT_EXECUTION_PAYMENT_STATUSES = ["pending", "submitted", "verified", "rejected"] as const;
export const PANDIT_EXECUTION_DEPOSIT_STATUSES = ["not_applicable", "pending", "partially_deposited", "deposited"] as const;

const panditExecutionExtraAssetSchema = new Schema(
  {
    name: { type: String, required: true },
    quantity: { type: Number, required: true, min: 1 },
    unitPrice: { type: Number, required: true, min: 0 },
    amount: { type: Number, required: true, min: 0 },
  },
  { _id: false },
);

const panditExecutionImageSchema = new Schema(
  {
    url: { type: String, required: true },
    uploadedAt: { type: Date, default: Date.now },
  },
  { _id: false },
);

const panditExecutionSchema = new Schema(
  {
    reachedOtpHash: { type: String, default: null },
    reachedOtpPlain: { type: String, default: null, select: false },
    reachedAt: { type: Date, default: null },
    reachedLocation: {
      type: new Schema({ lat: Number, lng: Number }, { _id: false }),
      default: null,
    },
    reachedOtpVerified: { type: Boolean, default: false },
    startedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },

    paymentMethod: { type: String, enum: PANDIT_EXECUTION_PAYMENT_METHODS, default: null },
    paymentStatus: { type: String, enum: PANDIT_EXECUTION_PAYMENT_STATUSES, default: "pending" },
    collectedAmount: { type: Number, default: 0 },
    paymentProofUrl: { type: String, default: null },

    extraAmount: { type: Number, default: 0 },
    extraAmountReason: { type: String, default: null },
    extraAssets: { type: [panditExecutionExtraAssetSchema], default: [] },

    // Cash the pandit holds for this booking and owes the company; zero for
    // online payments, which land with the company directly.
    companyDueAmount: { type: Number, default: 0 },
    settledAmount: { type: Number, default: 0, min: 0 },
    depositStatus: { type: String, enum: PANDIT_EXECUTION_DEPOSIT_STATUSES, default: "not_applicable" },
    depositId: { type: Schema.Types.ObjectId, ref: "PanditDeposit", default: null },
    depositedAt: { type: Date, default: null },

    images: { type: [panditExecutionImageSchema], default: [] },
  },
  { _id: false },
);

export const REQUEST_STATUSES = ["requested", "approved", "rejected"] as const;

const rescheduleRequestSchema = new Schema(
  {
    requestedDate: { type: Date, required: true },
    requestedTime: { type: String },
    reason: { type: String },
    status: { type: String, enum: REQUEST_STATUSES, default: "requested" },
    requestedAt: { type: Date, default: Date.now },
    resolvedAt: { type: Date },
    resolutionNote: { type: String },
  },
  { _id: false },
);

const cancelRequestSchema = new Schema(
  {
    reason: { type: String, required: true },
    notes: { type: String },
    status: { type: String, enum: REQUEST_STATUSES, default: "requested" },
    requestedAt: { type: Date, default: Date.now },
    resolvedAt: { type: Date },
    resolutionNote: { type: String },
  },
  { _id: false },
);

const bookingSchema = new Schema(
  {
    bookingId: { type: String, required: true, unique: true },

    customer: { type: Schema.Types.ObjectId, ref: "Customer", required: true },
    customerSnapshot: { type: customerSnapshotSchema, default: {} },

    serviceType: { type: String, enum: BOOKING_SERVICE_TYPES, required: true, default: "pooja" },
    pooja: { type: Schema.Types.ObjectId, ref: "Pooja" },
    festival: { type: Schema.Types.ObjectId, ref: "Festival", default: null },
    package: { type: packageSnapshotSchema },
    pujaItems: { type: [pujaItemSchema], default: [] },
    // Sent by the admin form; stops a double submit from creating two bookings.
    offlineRequestId: { type: String },
    selectedSamagri: { type: [selectedSamagriSchema], default: [] },

    address: { type: String },
    city: { type: String },
    landmark: { type: String },
    pincode: { type: String },
    gotra: { type: String },
    specialInstructions: { type: String },

    poojaDate: { type: Date, required: true },
    poojaTime: { type: String },
    // Set only for Pooja bookings made against an admin-managed Muhurat
    // schedule (Pooja + Date specific) — used to keep each slot's
    // bookedCount accurate for capacity limits.
    muhuratSlot: {
      type: new Schema(
        {
          muhurat: { type: Schema.Types.ObjectId, ref: "Muhurat", required: true },
          slotId: { type: Schema.Types.ObjectId, required: true },
        },
        { _id: false },
      ),
      default: null,
    },

    pandit: { type: Schema.Types.ObjectId, ref: "Pandit", default: null },

    status: { type: String, enum: BOOKING_STATUSES, default: "pending_payment" },

    pricing: { type: pricingSchema, default: {} },
    payments: { type: [paymentRecordSchema], default: [] },
    paymentStatus: { type: String, enum: PAYMENT_STATUSES, default: "unpaid" },
    paymentAttempts: { type: [paymentAttemptSchema], default: [] },
    // Status of the most recent gateway attempt (null = customer never
    // reached the payment page). Denormalised for list filtering.
    lastPaymentAttemptStatus: { type: String, enum: [...PAYMENT_ATTEMPT_STATUSES, null], default: null },
    // The checkout capture (HomeLead, source "checkout") this booking came from.
    checkoutLead: { type: Schema.Types.ObjectId, ref: "HomeLead", default: null },

    // Distinguishes a customer-initiated website booking from an
    // admin-entered offline booking, while both flow through this same model.
    bookingChannel: { type: String, enum: BOOKING_CHANNELS, required: true, default: "online" },
    bookingSource: { type: String, enum: BOOKING_SOURCES, required: true, default: "website" },
    // Where the customer booked from (decided by the server, never the request body).
    bookingPlatform: { type: String, enum: ["website", "android_app", "ios_app"], default: "website" },
    referral: { type: referralSchema },
    createdByAdmin: { type: Schema.Types.ObjectId, ref: "AdminUser", default: null },

    internalNotes: { type: [internalNoteSchema], default: [] },
    timeline: { type: [timelineEventSchema], default: [] },

    rescheduleRequest: { type: rescheduleRequestSchema, default: null },
    cancelRequest: { type: cancelRequestSchema, default: null },

    panditExecution: { type: panditExecutionSchema, default: () => ({}) },

    // Sent-flags for the reminder job, so each reminder goes out once. Cleared
    // when the puja date/time changes so reminders follow the new schedule.
    reminders: {
      type: new Schema(
        {
          dayBeforeSentAt: { type: Date, default: null },
          twoHourSentAt: { type: Date, default: null },
          paymentSentAt: { type: Date, default: null },
        },
        { _id: false },
      ),
      default: () => ({}),
    },
  },
  { timestamps: true },
);

bookingSchema.index({ offlineRequestId: 1 }, { unique: true, sparse: true });
bookingSchema.index({ status: 1, createdAt: -1 });
bookingSchema.index({ createdAt: -1 });
bookingSchema.index({ customer: 1 });
bookingSchema.index({ "paymentAttempts.txnid": 1 });
bookingSchema.index({ pandit: 1 });
bookingSchema.index({ status: 1, poojaDate: 1 });
bookingSchema.index({ bookingChannel: 1, bookingSource: 1 });
bookingSchema.index({ bookingPlatform: 1, createdAt: -1 });

export type BookingDocument = InferSchemaType<typeof bookingSchema>;
export const BookingModel = model("Booking", bookingSchema);
