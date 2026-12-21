import crypto from "node:crypto";
import mongoose from "mongoose";
import { env } from "../../config/env.js";
import { ApiError } from "../../lib/api-error.js";
import { generatePayURequestHash, generateTxnId, PAYU_BASE_URL, verifyPayUResponseHash } from "../../lib/payu.js";
import { searchPattern } from "../../lib/search-regex.js";
import { CounterModel } from "../../models/counter.model.js";
import { PanditModel } from "../../models/pandit.model.js";
import {
  PanditStoreCategoryModel,
  PanditStoreOrderModel,
  PanditStoreProductModel,
  PanditStoreShopModel,
} from "../../models/pandit-store.model.js";

type ProductDoc = InstanceType<typeof PanditStoreProductModel>;
type OrderDoc = InstanceType<typeof PanditStoreOrderModel>;

export type Fulfillment = "DELIVERY" | "PICKUP";
export type PaymentMethod = "GATEWAY" | "PAY_AT_SHOP";

const PAYU_PRODUCT_INFO = "PujariDekho Pandit Store";
export const PAYU_ENTITY_TYPE = "store_order";

// ---------------------------------------------------------------- presenters

export function inStockNow(p: Pick<ProductDoc, "inStock" | "stockQty">) {
  return p.inStock && (p.stockQty == null || p.stockQty > 0);
}

export function presentProduct(p: ProductDoc) {
  return {
    id: p._id.toString(),
    name: p.name,
    description: p.description ?? "",
    image_url: p.imageUrl ?? "",
    price: p.price,
    mrp: p.mrp,
    category: p.category,
    unit: p.unit ?? "",
    in_stock: inStockNow(p),
  };
}

export function presentAdminProduct(p: ProductDoc) {
  return { ...presentProduct(p), stock_qty: p.stockQty ?? null, is_active: p.isActive };
}

export function presentOrder(o: OrderDoc) {
  const pickup = o.fulfillment === "PICKUP";
  return {
    id: o.orderId,
    items: o.items.map((i) => ({ name: i.name, image_url: i.imageUrl ?? "", price: i.price, quantity: i.quantity })),
    subtotal: o.subtotal,
    discount: o.discount,
    delivery_fee: o.deliveryFee,
    total: o.total,
    status: o.status,
    payment_method: o.paymentMethod,
    payment_status: o.paymentStatus,
    fulfillment: o.fulfillment,
    redemption_code: pickup ? (o.redemptionCode ?? null) : null,
    redemption_expires_at: pickup && o.redemptionExpiresAt ? o.redemptionExpiresAt.toISOString() : null,
    address: o.fulfillment === "DELIVERY" ? (o.address ?? null) : null,
    created_at: (o as unknown as { createdAt: Date }).createdAt.toISOString(),
  };
}

// ---------------------------------------------------------------- catalogue (pandit side)

function pageParams(page?: number, pageSize?: number) {
  const p = page && page > 0 ? Math.floor(page) : 1;
  const size = pageSize && pageSize > 0 ? Math.min(Math.floor(pageSize), 50) : 20;
  return { page: p, size };
}

/** Categories that have at least one product on sale. */
export async function listStoreCategories() {
  const names = (await PanditStoreProductModel.distinct("category", { isActive: true })) as string[];
  const ordered = await PanditStoreCategoryModel.find({ name: { $in: names } }).sort({ sortOrder: 1, name: 1 }).lean();
  const known = new Set(ordered.map((c) => c.name));
  return [...ordered.map((c) => c.name), ...names.filter((n) => !known.has(n)).sort()];
}

export async function listStoreProducts(query: { category?: string; search?: string; page?: number; pageSize?: number }) {
  const { page, size } = pageParams(query.page, query.pageSize);
  const filter: Record<string, unknown> = { isActive: true };
  if (query.category) filter.category = query.category;
  if (query.search?.trim()) filter.name = { $regex: searchPattern(query.search), $options: "i" };
  const [items, total] = await Promise.all([
    PanditStoreProductModel.find(filter).sort({ createdAt: -1 }).skip((page - 1) * size).limit(size),
    PanditStoreProductModel.countDocuments(filter),
  ]);
  return { data: items.map(presentProduct), page, total_pages: Math.max(1, Math.ceil(total / size)) };
}

export async function getStoreProduct(id: string) {
  const product = mongoose.isValidObjectId(id) ? await PanditStoreProductModel.findOne({ _id: id, isActive: true }) : null;
  if (!product) throw ApiError.notFound("Product not found");
  return presentProduct(product);
}

// ---------------------------------------------------------------- stock

/** Takes the stock for every tracked item, or none of it. Returns the name of the first item that ran short. */
async function reserveStock(items: { product?: unknown; name: string; quantity: number }[]) {
  const done: { id: unknown; qty: number }[] = [];
  for (const item of items) {
    if (!item.product) continue;
    const product = await PanditStoreProductModel.findById(item.product).select("stockQty").lean();
    if (!product || product.stockQty == null) continue; // not tracked
    const res = await PanditStoreProductModel.updateOne(
      { _id: item.product, stockQty: { $gte: item.quantity } },
      { $inc: { stockQty: -item.quantity } },
    );
    if (res.modifiedCount !== 1) {
      for (const d of done) await PanditStoreProductModel.updateOne({ _id: d.id }, { $inc: { stockQty: d.qty } });
      return item.name;
    }
    done.push({ id: item.product, qty: item.quantity });
  }
  return null;
}

async function restoreStock(order: OrderDoc) {
  if (!order.stockDeducted) return;
  for (const item of order.items) {
    if (!item.product) continue;
    await PanditStoreProductModel.updateOne({ _id: item.product, stockQty: { $ne: null } }, { $inc: { stockQty: item.quantity } });
  }
  order.stockDeducted = false;
}

// ---------------------------------------------------------------- checkout

async function nextOrderId() {
  const counter = await CounterModel.findOneAndUpdate({ _id: "pandit-store-order" }, { $inc: { seq: 1 } }, { new: true, upsert: true }).lean();
  return `ORD${counter!.seq}`;
}

function unprocessable(message: string) {
  return new ApiError(422, message);
}

function newRedemptionCode() {
  return `PICK-${crypto.randomInt(0, 1_000_000).toString().padStart(6, "0")}`;
}

function paymentBlock(order: OrderDoc, pandit: { fullName: string; mobile: string; email?: string | null }, txnid: string) {
  const amount = order.total.toFixed(2);
  // PayU needs an email; pandits without one get a placeholder address.
  const email = pandit.email || `${pandit.mobile}@pandit.pujaridekho.com`;
  const firstname = pandit.fullName.split(" ")[0] || "Pandit";
  const base = `${env.API_PUBLIC_URL.replace(/\/$/, "")}/api/${env.API_VERSION}/payments/payu/callback`;
  const hash = generatePayURequestHash({ txnid, amount, productinfo: PAYU_PRODUCT_INFO, firstname, email, udf1: PAYU_ENTITY_TYPE, udf2: order.orderId });
  return {
    gateway: "payu",
    mode: env.PAYU_MODE,
    // PayU's public merchant key (the salt never leaves the server). "key" is PayU's own field name.
    key: env.PAYU_MERCHANT_KEY,
    key_id: env.PAYU_MERCHANT_KEY,
    gateway_order_id: txnid,
    txnid,
    // Must be the exact text that was hashed ("698.00", not 698): PayU re-hashes what the app posts.
    amount,
    currency: "INR",
    payment_url: PAYU_BASE_URL,
    productinfo: PAYU_PRODUCT_INFO,
    firstname,
    email,
    phone: pandit.mobile,
    surl: base,
    furl: base,
    udf1: PAYU_ENTITY_TYPE,
    udf2: order.orderId,
    hash,
  };
}

export interface CheckoutInput {
  items: { productId: string; quantity: number }[];
  /** The store is pickup-only; "DELIVERY" is refused. Omitted means pickup. */
  fulfillment?: Fulfillment;
  paymentMethod: PaymentMethod;
}

export async function createStoreOrder(panditId: string, input: CheckoutInput) {
  if (input.fulfillment && input.fulfillment !== "PICKUP") {
    throw ApiError.badRequest("Delivery is not available. Orders are picked up at a partner shop.");
  }

  // Same product twice in the cart counts once.
  const wanted = new Map<string, number>();
  for (const it of input.items) wanted.set(it.productId, (wanted.get(it.productId) ?? 0) + it.quantity);

  const lines: { product: unknown; name: string; imageUrl: string; price: number; mrp: number; quantity: number }[] = [];
  let subtotal = 0;
  let discount = 0;
  for (const [productId, quantity] of wanted) {
    const product = mongoose.isValidObjectId(productId) ? await PanditStoreProductModel.findOne({ _id: productId, isActive: true }) : null;
    if (!product) throw unprocessable("An item in your cart is no longer available");
    if (!inStockNow(product)) throw unprocessable(`${product.name} is out of stock`);
    if (product.stockQty != null && product.stockQty < quantity) {
      throw unprocessable(`Only ${product.stockQty} of ${product.name} left in stock`);
    }
    subtotal += product.price * quantity;
    discount += Math.max(0, product.mrp - product.price) * quantity;
    lines.push({ product: product._id, name: product.name, imageUrl: product.imageUrl ?? "", price: product.price, mrp: product.mrp, quantity });
  }
  // Pickup only: there is no delivery charge. (delivery_fee stays in the response, always 0, for the app.)
  const deliveryFee = 0;
  const total = subtotal;

  const pandit = await PanditModel.findById(panditId).select("fullName mobile email");
  if (!pandit) throw ApiError.unauthorized("Session is no longer valid");

  // Pay at shop: the goods are put aside now. Online payment: taken when the payment is confirmed.
  const holdStockNow = input.paymentMethod === "PAY_AT_SHOP";
  if (holdStockNow) {
    const short = await reserveStock(lines);
    if (short) throw unprocessable(`${short} is out of stock`);
  }

  const txnid = input.paymentMethod === "GATEWAY" ? generateTxnId() : null;
  let order: OrderDoc | null = null;
  try {
    for (let attempt = 0; attempt < 5 && !order; attempt++) {
      try {
        order = await PanditStoreOrderModel.create({
          orderId: await nextOrderId(),
          pandit: pandit._id,
          panditSnapshot: { name: pandit.fullName, mobile: pandit.mobile },
          items: lines,
          subtotal,
          discount,
          deliveryFee,
          total,
          status: "PLACED",
          paymentMethod: input.paymentMethod,
          fulfillment: "PICKUP",
          address: null,
          redemptionCode: newRedemptionCode(),
          redemptionExpiresAt: new Date(Date.now() + env.STORE_PICKUP_CODE_DAYS * 86_400_000),
          paymentTxnIds: txnid ? [txnid] : [],
          stockDeducted: holdStockNow,
          timeline: [{ status: "PLACED", note: "Order placed", changedAt: new Date() }],
        });
      } catch (err) {
        // A pickup code clash is a 1-in-a-million event: just draw another one.
        const e = err as { code?: number; keyPattern?: Record<string, unknown> };
        if (e.code === 11000 && e.keyPattern?.redemptionCode) continue;
        throw err;
      }
    }
    if (!order) throw ApiError.internal("Could not create the order. Please try again.");
  } catch (err) {
    if (holdStockNow) {
      for (const l of lines) await PanditStoreProductModel.updateOne({ _id: l.product, stockQty: { $ne: null } }, { $inc: { stockQty: l.quantity } });
    }
    throw err;
  }

  return { ...presentOrder(order), ...(txnid ? { payment: paymentBlock(order, pandit, txnid) } : {}) };
}

async function ownOrder(panditId: string, orderId: string) {
  const order = await PanditStoreOrderModel.findOne({ orderId, pandit: panditId });
  if (!order) throw ApiError.notFound("Order not found");
  return order;
}

export async function listMyStoreOrders(panditId: string) {
  const orders = await PanditStoreOrderModel.find({ pandit: panditId }).sort({ createdAt: -1 }).limit(200);
  return orders.map(presentOrder);
}

export async function getMyStoreOrder(panditId: string, orderId: string) {
  return presentOrder(await ownOrder(panditId, orderId));
}

/** A fresh payment attempt for an order that is still unpaid (the first attempt failed or was abandoned). */
export async function retryStorePayment(panditId: string, orderId: string) {
  const order = await ownOrder(panditId, orderId);
  if (order.paymentMethod !== "GATEWAY") throw ApiError.badRequest("This order is not paid online");
  if (order.paymentStatus !== "unpaid" || order.status === "CANCELLED") throw ApiError.badRequest("This order cannot be paid now");
  const pandit = await PanditModel.findById(panditId).select("fullName mobile email");
  if (!pandit) throw ApiError.unauthorized("Session is no longer valid");
  const txnid = generateTxnId();
  order.paymentTxnIds.push(txnid);
  await order.save();
  return { ...presentOrder(order), payment: paymentBlock(order, pandit, txnid) };
}

// ---------------------------------------------------------------- payment result

export interface PayUResultBody {
  status?: string;
  txnid?: string;
  amount?: string;
  productinfo?: string;
  firstname?: string;
  email?: string;
  udf1?: string;
  udf2?: string;
  hash?: string;
  mihpayid?: string;
}

/**
 * Applies a PayU result that has ALREADY passed signature verification. Safe to
 * call more than once for the same payment (PayU repeats callbacks, and the app
 * confirms too).
 */
export async function applyStorePayuResult(body: PayUResultBody) {
  const order = await PanditStoreOrderModel.findOne({ orderId: body.udf2 });
  if (!order) throw ApiError.notFound("Order not found");
  if (!body.txnid || !order.paymentTxnIds.includes(body.txnid)) throw ApiError.badRequest("Unknown payment for this order");

  const succeeded = body.status === "success";
  if (!succeeded) {
    order.timeline.push({ status: order.status, note: "Online payment failed or was cancelled", changedAt: new Date() } as never);
    await order.save();
    return { succeeded, order };
  }

  // Money must match the order exactly, whatever the gateway page said.
  if (Math.abs(Number(body.amount) - order.total) > 0.01) {
    order.timeline.push({ status: order.status, note: `Payment of Rs ${body.amount} ignored: order total is Rs ${order.total}`, changedAt: new Date() } as never);
    await order.save();
    throw ApiError.badRequest("Paid amount does not match the order total");
  }
  if (order.paymentStatus === "paid" || order.paymentStatus === "refund_pending" || order.paymentStatus === "refunded") {
    return { succeeded, order };
  }

  order.gatewayPaymentId = body.mihpayid ?? body.txnid;
  if (order.status === "CANCELLED") {
    // Paid after the pandit cancelled: the money has to go back.
    order.paymentStatus = "refund_pending";
    order.timeline.push({ status: order.status, note: "Payment received after cancellation, refund to be processed", changedAt: new Date() } as never);
    await order.save();
    return { succeeded, order };
  }

  order.paymentStatus = "paid";
  if (order.status === "PLACED") order.status = "PAID";
  if (!order.stockDeducted) {
    const short = await reserveStock(order.items);
    if (short) {
      order.stockShortfall = true;
      order.timeline.push({ status: order.status, note: `Stock ran out for ${short} before payment was confirmed: needs attention`, changedAt: new Date() } as never);
    } else {
      order.stockDeducted = true;
    }
  }
  order.timeline.push({ status: order.status, note: "Online payment received", changedAt: new Date() } as never);
  await order.save();
  return { succeeded, order };
}

/** The app reports the PayU result it got from the SDK; the signature decides whether it is believed. */
export async function verifyStorePayment(panditId: string, orderId: string, body: PayUResultBody) {
  const order = await ownOrder(panditId, orderId);
  if (order.paymentMethod !== "GATEWAY") throw ApiError.badRequest("This order is not paid online");
  const pandit = await PanditModel.findById(panditId).select("fullName email mobile");
  const firstname = (pandit?.fullName ?? "").split(" ")[0] || "Pandit";
  const email = pandit?.email || `${pandit?.mobile}@pandit.pujaridekho.com`;
  const fields = {
    status: body.status ?? "",
    txnid: body.txnid ?? "",
    amount: body.amount ?? "",
    productinfo: body.productinfo ?? PAYU_PRODUCT_INFO,
    firstname: body.firstname ?? firstname,
    email: body.email ?? email,
    udf1: body.udf1 ?? PAYU_ENTITY_TYPE,
    udf2: body.udf2 ?? order.orderId,
    hash: body.hash ?? "",
  };
  if (!fields.txnid || !fields.hash || !verifyPayUResponseHash(fields)) throw ApiError.badRequest("Payment signature verification failed");
  if (fields.udf2 !== order.orderId) throw ApiError.badRequest("Payment does not belong to this order");
  await applyStorePayuResult({ ...fields, mihpayid: body.mihpayid });
  return presentOrder((await PanditStoreOrderModel.findById(order._id))!);
}

// ---------------------------------------------------------------- cancel

const CANCELLABLE: string[] = ["PLACED", "PAID", "READY_FOR_PICKUP"];

async function cancelOrderDoc(order: OrderDoc, note: string) {
  if (!CANCELLABLE.includes(order.status)) throw ApiError.badRequest("This order can no longer be cancelled");
  await restoreStock(order);
  order.status = "CANCELLED";
  if (order.paymentStatus === "paid" && order.paymentMethod === "GATEWAY") order.paymentStatus = "refund_pending";
  order.timeline.push({
    status: "CANCELLED",
    note: order.paymentStatus === "refund_pending" ? `${note}. Refund to be processed` : note,
    changedAt: new Date(),
  } as never);
  await order.save();
  return order;
}

export async function cancelMyStoreOrder(panditId: string, orderId: string) {
  return presentOrder(await cancelOrderDoc(await ownOrder(panditId, orderId), "Cancelled by pandit"));
}

// ---------------------------------------------------------------- shop redemption

export function hashShopKey(key: string) {
  return crypto.createHash("sha256").update(key).digest("hex");
}

export async function redeemPickupCode(shopId: string, rawCode: string) {
  const code = rawCode.trim().toUpperCase();
  const now = new Date();
  // One atomic step: only an unused, unexpired, paid-or-pay-at-shop pickup order matches, so a code can never be used twice.
  const order = await PanditStoreOrderModel.findOneAndUpdate(
    {
      redemptionCode: code,
      fulfillment: "PICKUP",
      redeemedAt: null,
      redemptionExpiresAt: { $gt: now },
      status: { $in: ["PLACED", "PAID", "READY_FOR_PICKUP"] },
      $or: [{ paymentMethod: "PAY_AT_SHOP" }, { paymentStatus: "paid" }],
    },
    {
      $set: { status: "COLLECTED", paymentStatus: "paid", redeemedAt: now, redeemedByShop: shopId },
      $push: { timeline: { status: "COLLECTED", note: "Collected at partner shop", changedAt: now } },
    },
    { new: true },
  );
  if (order) return order;

  const existing = await PanditStoreOrderModel.findOne({ redemptionCode: code });
  if (!existing) throw ApiError.notFound("Invalid code");
  if (existing.redeemedAt || existing.status === "COLLECTED") throw ApiError.conflict("This code has already been used");
  if (existing.status === "CANCELLED") throw ApiError.badRequest("This order was cancelled");
  if (existing.redemptionExpiresAt && existing.redemptionExpiresAt <= now) {
    // An expired pickup is let go, so the goods go back on sale.
    await cancelOrderDoc(existing, "Pickup code expired").catch(() => undefined);
    throw new ApiError(410, "This code has expired");
  }
  throw ApiError.badRequest("This order has not been paid yet");
}

export function presentShopOrder(o: OrderDoc) {
  return { ...presentOrder(o), pandit_name: o.panditSnapshot?.name ?? null };
}

// ---------------------------------------------------------------- admin

export interface ProductInput {
  name?: string;
  description?: string;
  price?: number;
  mrp?: number;
  category?: string;
  unit?: string;
  stockQty?: number | null;
  inStock?: boolean;
  imageUrl?: string;
}

async function ensureCategory(name: string) {
  await PanditStoreCategoryModel.updateOne({ name }, { $setOnInsert: { name } }, { upsert: true });
}

export async function createStoreProduct(input: ProductInput) {
  const price = input.price!;
  const mrp = input.mrp ?? price;
  if (mrp < price) throw ApiError.badRequest("MRP cannot be lower than the selling price");
  const product = await PanditStoreProductModel.create({
    name: input.name,
    description: input.description ?? "",
    price,
    mrp,
    category: input.category,
    unit: input.unit ?? "",
    stockQty: input.stockQty ?? null,
    inStock: input.inStock ?? true,
    imageUrl: input.imageUrl ?? "",
  });
  await ensureCategory(product.category);
  return product;
}

export async function updateStoreProduct(id: string, input: ProductInput) {
  const product = mongoose.isValidObjectId(id) ? await PanditStoreProductModel.findById(id) : null;
  if (!product) throw ApiError.notFound("Product not found");
  if (input.name !== undefined) product.name = input.name;
  if (input.description !== undefined) product.description = input.description;
  if (input.price !== undefined) product.price = input.price;
  if (input.mrp !== undefined) product.mrp = input.mrp;
  if (input.category !== undefined) product.category = input.category;
  if (input.unit !== undefined) product.unit = input.unit;
  if (input.imageUrl !== undefined) product.imageUrl = input.imageUrl;
  if (input.stockQty !== undefined) {
    product.stockQty = input.stockQty;
    // Topping the stock up puts it back on sale unless the admin says otherwise.
    if (input.stockQty != null && input.stockQty > 0 && input.inStock === undefined) product.inStock = true;
  }
  if (input.inStock !== undefined) product.inStock = input.inStock;
  if (product.mrp < product.price) throw ApiError.badRequest("MRP cannot be lower than the selling price");
  await product.save();
  await ensureCategory(product.category);
  return product;
}

export async function deactivateStoreProduct(id: string) {
  const product = mongoose.isValidObjectId(id) ? await PanditStoreProductModel.findByIdAndUpdate(id, { isActive: false }, { new: true }) : null;
  if (!product) throw ApiError.notFound("Product not found");
  return product;
}

export async function listAdminStoreProducts(query: { search?: string; category?: string; page?: number; pageSize?: number }) {
  const { page, size } = pageParams(query.page, query.pageSize);
  const filter: Record<string, unknown> = {};
  if (query.category) filter.category = query.category;
  if (query.search?.trim()) filter.name = { $regex: searchPattern(query.search), $options: "i" };
  const [items, total] = await Promise.all([
    PanditStoreProductModel.find(filter).sort({ createdAt: -1 }).skip((page - 1) * size).limit(size),
    PanditStoreProductModel.countDocuments(filter),
  ]);
  return { data: items.map(presentAdminProduct), page, total_pages: Math.max(1, Math.ceil(total / size)) };
}

export async function listAdminCategories() {
  const cats = await PanditStoreCategoryModel.find().sort({ sortOrder: 1, name: 1 }).lean();
  return cats.map((c) => ({ id: c._id.toString(), name: c.name }));
}

export async function createAdminCategory(name: string) {
  const exists = await PanditStoreCategoryModel.findOne({ name });
  if (exists) throw ApiError.conflict("This category already exists");
  const c = await PanditStoreCategoryModel.create({ name });
  return { id: c._id.toString(), name: c.name };
}

export async function deleteAdminCategory(id: string) {
  const cat = mongoose.isValidObjectId(id) ? await PanditStoreCategoryModel.findById(id) : null;
  if (!cat) throw ApiError.notFound("Category not found");
  const inUse = await PanditStoreProductModel.countDocuments({ category: cat.name, isActive: true });
  if (inUse > 0) throw ApiError.conflict(`${inUse} product(s) still use this category`);
  await cat.deleteOne();
}

const ADMIN_STATUS_STEPS: Record<string, string[]> = {
  PLACED: ["READY_FOR_PICKUP"],
  PAID: ["READY_FOR_PICKUP"],
  READY_FOR_PICKUP: ["COLLECTED"],
};

export async function listAdminStoreOrders(query: { status?: string; page?: number; pageSize?: number }) {
  const { page, size } = pageParams(query.page, query.pageSize);
  const filter: Record<string, unknown> = {};
  if (query.status) filter.status = query.status;
  const [items, total] = await Promise.all([
    PanditStoreOrderModel.find(filter).sort({ createdAt: -1 }).skip((page - 1) * size).limit(size),
    PanditStoreOrderModel.countDocuments(filter),
  ]);
  return {
    data: items.map((o) => ({
      ...presentOrder(o),
      pandit_name: o.panditSnapshot?.name ?? null,
      pandit_mobile: o.panditSnapshot?.mobile ?? null,
      stock_shortfall: o.stockShortfall,
    })),
    page,
    total_pages: Math.max(1, Math.ceil(total / size)),
  };
}

export async function adminUpdateStoreOrder(orderId: string, input: { status?: string; paymentStatus?: string }) {
  const order = await PanditStoreOrderModel.findOne({ orderId });
  if (!order) throw ApiError.notFound("Order not found");
  if (input.paymentStatus) {
    if (input.paymentStatus !== "refunded" || order.paymentStatus !== "refund_pending") {
      throw ApiError.badRequest("Only a pending refund can be marked as refunded");
    }
    order.paymentStatus = "refunded";
    order.timeline.push({ status: order.status, note: "Refund processed", changedAt: new Date() } as never);
  }
  if (input.status) {
    if (input.status === "CANCELLED") {
      await cancelOrderDoc(order, "Cancelled by admin");
    } else {
      const allowed = ADMIN_STATUS_STEPS[order.status] ?? [];
      if (!allowed.includes(input.status)) throw ApiError.badRequest(`Cannot move an order from ${order.status} to ${input.status}`);
      if (order.paymentMethod === "GATEWAY" && order.paymentStatus !== "paid") throw ApiError.badRequest("This order has not been paid yet");
      order.status = input.status as OrderDoc["status"];
      if (input.status === "COLLECTED") order.paymentStatus = "paid";
      order.timeline.push({ status: input.status, note: "Updated by admin", changedAt: new Date() } as never);
    }
  }
  await order.save();
  return presentOrder(order);
}

// Shops

export async function createStoreShop(name: string) {
  const key = `psk_${crypto.randomBytes(24).toString("hex")}`;
  const shop = await PanditStoreShopModel.create({ name, keyHash: hashShopKey(key), keyPreview: key.slice(0, 8) });
  // The key is shown once here and never again; only its hash is stored.
  return { id: shop._id.toString(), name: shop.name, api_key: key };
}

export async function rotateStoreShopKey(id: string) {
  const shop = mongoose.isValidObjectId(id) ? await PanditStoreShopModel.findById(id) : null;
  if (!shop) throw ApiError.notFound("Shop not found");
  const key = `psk_${crypto.randomBytes(24).toString("hex")}`;
  shop.keyHash = hashShopKey(key);
  shop.keyPreview = key.slice(0, 8);
  await shop.save();
  return { id: shop._id.toString(), name: shop.name, api_key: key };
}

export async function listStoreShops() {
  const shops = await PanditStoreShopModel.find().sort({ createdAt: -1 }).lean();
  return shops.map((s) => ({ id: s._id.toString(), name: s.name, key_preview: `${s.keyPreview}…`, is_active: s.isActive }));
}

export async function setStoreShopActive(id: string, isActive: boolean) {
  const shop = mongoose.isValidObjectId(id) ? await PanditStoreShopModel.findByIdAndUpdate(id, { isActive }, { new: true }) : null;
  if (!shop) throw ApiError.notFound("Shop not found");
  return { id: shop._id.toString(), name: shop.name, is_active: shop.isActive };
}
