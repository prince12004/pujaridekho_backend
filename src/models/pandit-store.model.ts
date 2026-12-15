import { Schema, model, type InferSchemaType } from "mongoose";

// Pandit Store: a small in-app shop for pandits (samagri, books, clothing...).
// Kept apart from the customer shop (Product / Order) on purpose: different
// fields (unit, MRP, pickup at a partner shop) and different buyers.

const categorySchema = new Schema(
  {
    name: { type: String, required: true, trim: true, unique: true },
    sortOrder: { type: Number, default: 0 },
  },
  { timestamps: true },
);
export const PanditStoreCategoryModel = model("PanditStoreCategory", categorySchema);

const productSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    description: { type: String, default: "" },
    imageUrl: { type: String, default: "" },
    price: { type: Number, required: true, min: 0 },
    // Original price, shown struck through. Equal to price when there is no discount.
    mrp: { type: Number, required: true, min: 0 },
    category: { type: String, required: true, trim: true, index: true },
    unit: { type: String, default: "" },
    // null = stock is not tracked (only the inStock flag decides).
    stockQty: { type: Number, default: null, min: 0 },
    inStock: { type: Boolean, default: true },
    // false = removed from the store (soft delete) so past orders stay valid.
    isActive: { type: Boolean, default: true, index: true },
  },
  { timestamps: true },
);
export const PanditStoreProductModel = model("PanditStoreProduct", productSchema);

export const STORE_ORDER_STATUSES = ["PLACED", "PAID", "READY_FOR_PICKUP", "COLLECTED", "SHIPPED", "DELIVERED", "CANCELLED"] as const;
export const STORE_FULFILLMENTS = ["DELIVERY", "PICKUP"] as const;
export const STORE_PAYMENT_METHODS = ["GATEWAY", "PAY_AT_SHOP"] as const;
export const STORE_PAYMENT_STATUSES = ["unpaid", "paid", "refund_pending", "refunded"] as const;

const orderItemSchema = new Schema(
  {
    product: { type: Schema.Types.ObjectId, ref: "PanditStoreProduct" },
    // Frozen at order time: later catalogue edits never change a past order.
    name: { type: String, required: true },
    imageUrl: { type: String, default: "" },
    price: { type: Number, required: true, min: 0 },
    mrp: { type: Number, required: true, min: 0 },
    quantity: { type: Number, required: true, min: 1 },
  },
  { _id: false },
);

const orderSchema = new Schema(
  {
    orderId: { type: String, required: true, unique: true },
    pandit: { type: Schema.Types.ObjectId, ref: "Pandit", required: true, index: true },
    panditSnapshot: { name: String, mobile: String },
    items: { type: [orderItemSchema], default: [] },
    subtotal: { type: Number, required: true, min: 0 },
    discount: { type: Number, default: 0, min: 0 },
    deliveryFee: { type: Number, default: 0, min: 0 },
    total: { type: Number, required: true, min: 0 },
    status: { type: String, enum: STORE_ORDER_STATUSES, default: "PLACED", index: true },
    paymentMethod: { type: String, enum: STORE_PAYMENT_METHODS, required: true },
    paymentStatus: { type: String, enum: STORE_PAYMENT_STATUSES, default: "unpaid" },
    fulfillment: { type: String, enum: STORE_FULFILLMENTS, required: true },
    address: { type: String, default: null },

    // Pickup only. Single use, expires.
    redemptionCode: { type: String, unique: true, sparse: true },
    redemptionExpiresAt: { type: Date },
    redeemedAt: { type: Date, default: null },
    redeemedByShop: { type: Schema.Types.ObjectId, ref: "PanditStoreShop" },

    // Every PayU attempt gets its own txnid; a callback is only accepted for one of these.
    paymentTxnIds: { type: [String], default: [] },
    gatewayPaymentId: { type: String },

    stockDeducted: { type: Boolean, default: false },
    // Paid, but the stock had run out in the meantime: needs a person to look at it.
    stockShortfall: { type: Boolean, default: false },

    timeline: {
      type: [new Schema({ status: String, note: String, changedAt: { type: Date, default: Date.now } }, { _id: false })],
      default: [],
    },
  },
  { timestamps: true },
);
orderSchema.index({ pandit: 1, createdAt: -1 });
export const PanditStoreOrderModel = model("PanditStoreOrder", orderSchema);

// A partner shop that hands over pickup orders. It signs in with an API key
// (stored hashed), separate from admin / pandit / customer logins.
const shopSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    keyHash: { type: String, required: true, unique: true },
    keyPreview: { type: String, required: true },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true },
);
export const PanditStoreShopModel = model("PanditStoreShop", shopSchema);

export type PanditStoreProductDoc = InferSchemaType<typeof productSchema> & { _id: Schema.Types.ObjectId };
