import type { Request, Response } from "express";
import { z } from "zod";
import { asyncHandler } from "../../lib/async-handler.js";
import { sendSuccess } from "../../lib/api-response.js";
import { recordAuditLog } from "../../lib/audit.js";
import { ApiError } from "../../lib/api-error.js";
import { saveFile } from "../../lib/cloud-storage.js";
import {
  adminUpdateStoreOrder,
  cancelMyStoreOrder,
  createAdminCategory,
  createStoreOrder,
  createStoreProduct,
  createStoreShop,
  deactivateStoreProduct,
  deleteAdminCategory,
  getMyStoreOrder,
  getStoreProduct,
  listAdminCategories,
  listAdminStoreOrders,
  listAdminStoreProducts,
  listMyStoreOrders,
  listStoreCategories,
  listStoreProducts,
  listStoreShops,
  presentAdminProduct,
  presentShopOrder,
  redeemPickupCode,
  retryStorePayment,
  rotateStoreShopKey,
  setStoreShopActive,
  updateStoreProduct,
  verifyStorePayment,
} from "./pandit-store.service.js";

const pageQuery = z.object({
  category: z.string().optional(),
  search: z.string().optional(),
  page: z.coerce.number().optional(),
  page_size: z.coerce.number().optional(),
});

// ------------------------------------------------------------ pandit app

export const getCategories = asyncHandler(async (_req: Request, res: Response) => {
  sendSuccess(res, await listStoreCategories());
});

export const getProducts = asyncHandler(async (req: Request, res: Response) => {
  const q = pageQuery.parse(req.query);
  const result = await listStoreProducts({ category: q.category, search: q.search, page: q.page, pageSize: q.page_size });
  // Spec shape: { data: [...], page, total_pages } at the top level.
  res.json({ success: true, ...result });
});

export const getProduct = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await getStoreProduct(req.params.id));
});

const checkoutSchema = z.object({
  items: z.array(z.object({ product_id: z.string().min(1), quantity: z.number().int().min(1).max(99) })).min(1).max(50),
  // Pickup at a partner shop is the only option; "DELIVERY" gets a clear refusal from the service.
  fulfillment: z.enum(["DELIVERY", "PICKUP"]).optional(),
  payment_method: z.enum(["GATEWAY", "PAY_AT_SHOP"]),
});

export const postOrder = asyncHandler(async (req: Request, res: Response) => {
  const body = checkoutSchema.parse(req.body);
  const order = await createStoreOrder(req.pandit!.id, {
    items: body.items.map((i) => ({ productId: i.product_id, quantity: i.quantity })),
    fulfillment: body.fulfillment,
    paymentMethod: body.payment_method,
  });
  sendSuccess(res, order, "Order placed", 201);
});

const verifySchema = z.object({
  txnid: z.string().min(1),
  status: z.string().min(1),
  amount: z.union([z.string(), z.number()]).transform(String),
  hash: z.string().min(1),
  mihpayid: z.string().optional(),
  // Also accepted under the names used in the spec.
  gateway_payment_id: z.string().optional(),
  productinfo: z.string().optional(),
  firstname: z.string().optional(),
  email: z.string().optional(),
  udf1: z.string().optional(),
  udf2: z.string().optional(),
});

export const postVerifyPayment = asyncHandler(async (req: Request, res: Response) => {
  const body = verifySchema.parse(req.body);
  sendSuccess(res, await verifyStorePayment(req.pandit!.id, req.params.id, { ...body, mihpayid: body.mihpayid ?? body.gateway_payment_id }));
});

export const postRetryPayment = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await retryStorePayment(req.pandit!.id, req.params.id));
});

export const getOrders = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await listMyStoreOrders(req.pandit!.id));
});

export const getOrder = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await getMyStoreOrder(req.pandit!.id, req.params.id));
});

export const postCancelOrder = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await cancelMyStoreOrder(req.pandit!.id, req.params.id));
});

// ------------------------------------------------------------ admin

const productSchema = z.object({
  name: z.string().trim().min(1),
  description: z.string().optional(),
  price: z.number().min(0),
  mrp: z.number().min(0).optional(),
  category: z.string().trim().min(1),
  unit: z.string().optional(),
  stock_qty: z.number().int().min(0).nullable().optional(),
  in_stock: z.boolean().optional(),
  image_url: z.string().optional(),
});

function toInput(b: Partial<z.infer<typeof productSchema>>) {
  return {
    name: b.name,
    description: b.description,
    price: b.price,
    mrp: b.mrp,
    category: b.category,
    unit: b.unit,
    stockQty: b.stock_qty,
    inStock: b.in_stock,
    imageUrl: b.image_url,
  };
}

export const adminGetProducts = asyncHandler(async (req: Request, res: Response) => {
  const q = pageQuery.parse(req.query);
  res.json({ success: true, ...(await listAdminStoreProducts({ search: q.search, category: q.category, page: q.page, pageSize: q.page_size })) });
});

export const adminPostProduct = asyncHandler(async (req: Request, res: Response) => {
  const product = await createStoreProduct(toInput(productSchema.parse(req.body)));
  await recordAuditLog(req, req.admin!, { action: "create", entityType: "PanditStoreProduct", entityId: product._id.toString(), description: `Created store product "${product.name}"` });
  sendSuccess(res, presentAdminProduct(product), "Product created", 201);
});

export const adminPutProduct = asyncHandler(async (req: Request, res: Response) => {
  const product = await updateStoreProduct(req.params.id, toInput(productSchema.partial().parse(req.body)));
  await recordAuditLog(req, req.admin!, { action: "update", entityType: "PanditStoreProduct", entityId: product._id.toString(), description: `Updated store product "${product.name}"` });
  sendSuccess(res, presentAdminProduct(product), "Product updated");
});

export const adminDeleteProduct = asyncHandler(async (req: Request, res: Response) => {
  const product = await deactivateStoreProduct(req.params.id);
  await recordAuditLog(req, req.admin!, { action: "delete", entityType: "PanditStoreProduct", entityId: product._id.toString(), description: `Removed store product "${product.name}"` });
  sendSuccess(res, presentAdminProduct(product), "Product removed from the store");
});

export const adminPostProductImage = asyncHandler(async (req: Request, res: Response) => {
  if (!req.file) throw ApiError.badRequest("Choose an image to upload (field name: image)");
  const saved = await saveFile(req.file.buffer, req.file.originalname, req.file.mimetype);
  const product = await updateStoreProduct(req.params.id, { imageUrl: saved.url });
  sendSuccess(res, presentAdminProduct(product), "Image uploaded");
});

export const adminGetCategories = asyncHandler(async (_req: Request, res: Response) => {
  sendSuccess(res, await listAdminCategories());
});

export const adminPostCategory = asyncHandler(async (req: Request, res: Response) => {
  const { name } = z.object({ name: z.string().trim().min(1) }).parse(req.body);
  sendSuccess(res, await createAdminCategory(name), "Category created", 201);
});

export const adminDeleteCategory = asyncHandler(async (req: Request, res: Response) => {
  await deleteAdminCategory(req.params.id);
  sendSuccess(res, { id: req.params.id }, "Category deleted");
});

export const adminGetOrders = asyncHandler(async (req: Request, res: Response) => {
  const q = z.object({ status: z.string().optional(), page: z.coerce.number().optional(), page_size: z.coerce.number().optional() }).parse(req.query);
  res.json({ success: true, ...(await listAdminStoreOrders({ status: q.status, page: q.page, pageSize: q.page_size })) });
});

export const adminPatchOrder = asyncHandler(async (req: Request, res: Response) => {
  const body = z
    .object({
      status: z.enum(["READY_FOR_PICKUP", "COLLECTED", "CANCELLED"]).optional(),
      payment_status: z.enum(["refunded"]).optional(),
    })
    .refine((b) => b.status || b.payment_status, "Nothing to update")
    .parse(req.body);
  const order = await adminUpdateStoreOrder(req.params.id, { status: body.status, paymentStatus: body.payment_status });
  await recordAuditLog(req, req.admin!, { action: "update", entityType: "PanditStoreOrder", entityId: order.id, description: `Store order ${order.id}: ${body.status ?? "refund processed"}` });
  sendSuccess(res, order, "Order updated");
});

export const adminGetShops = asyncHandler(async (_req: Request, res: Response) => {
  sendSuccess(res, await listStoreShops());
});

export const adminPostShop = asyncHandler(async (req: Request, res: Response) => {
  const { name } = z.object({ name: z.string().trim().min(1) }).parse(req.body);
  const shop = await createStoreShop(name);
  await recordAuditLog(req, req.admin!, { action: "create", entityType: "PanditStoreShop", entityId: shop.id, description: `Added partner shop "${shop.name}"` });
  sendSuccess(res, shop, "Shop created. Copy the API key now: it is not shown again.", 201);
});

export const adminRotateShopKey = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await rotateStoreShopKey(req.params.id), "New API key created. The old key no longer works.");
});

export const adminPatchShop = asyncHandler(async (req: Request, res: Response) => {
  const { is_active } = z.object({ is_active: z.boolean() }).parse(req.body);
  sendSuccess(res, await setStoreShopActive(req.params.id, is_active));
});

// ------------------------------------------------------------ partner shop

export const shopRedeem = asyncHandler(async (req: Request, res: Response) => {
  const { code } = z.object({ code: z.string().trim().min(1).max(40) }).parse(req.body);
  const order = await redeemPickupCode(req.shop!.id, code);
  sendSuccess(res, { order: presentShopOrder(order) });
});
