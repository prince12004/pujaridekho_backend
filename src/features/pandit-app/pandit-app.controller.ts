import type { Request, Response } from "express";
import { z } from "zod";
import { asyncHandler } from "../../lib/async-handler.js";
import { sendSuccess } from "../../lib/api-response.js";
import { ApiError } from "../../lib/api-error.js";
import * as svc from "./pandit-app.service.js";

export const getProfile = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await svc.getProfile(req.pandit!.id));
});

const availabilitySchema = z.object({ is_available: z.boolean() });
export const postAvailability = asyncHandler(async (req: Request, res: Response) => {
  const { is_available } = availabilitySchema.parse(req.body);
  sendSuccess(res, await svc.setAvailability(req.pandit!.id, is_available));
});

export const getHome = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await svc.getHome(req.pandit!.id));
});

export const getBookings = asyncHandler(async (req: Request, res: Response) => {
  const status = typeof req.query.status === "string" ? req.query.status : undefined;
  sendSuccess(res, await svc.listBookings(req.pandit!.id, status));
});

export const getBookingDetails = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await svc.getBookingDetails(req.pandit!.id, req.params.id));
});

export const postBookingReachedOtp = asyncHandler(async (req: Request, res: Response) => {
  const result = await svc.sendReachedOtp(req.pandit!.id, req.params.id);
  // Flat shape (no `data` wrapper) — matches the Flutter repository, which
  // reads `response.data['demo_otp']` directly off the response root.
  res.status(200).json({ success: true, message: result.message, demo_otp: result.demo_otp });
});

const reachedSchema = z.object({ otp: z.string().min(1), latitude: z.number().optional(), longitude: z.number().optional() });
export const postBookingReached = asyncHandler(async (req: Request, res: Response) => {
  const { otp, latitude, longitude } = reachedSchema.parse(req.body);
  sendSuccess(res, await svc.markReached(req.pandit!.id, req.params.id, otp, latitude, longitude));
});

export const postBookingStart = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await svc.startPuja(req.pandit!.id, req.params.id));
});

export const postBookingImages = asyncHandler(async (req: Request, res: Response) => {
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  if (files.length === 0) throw ApiError.badRequest("Attach at least one image.");
  sendSuccess(res, await svc.uploadBookingImages(req.pandit!.id, req.params.id, files));
});

const extraAmountSchema = z.object({ amount: z.number(), reason: z.string().optional().default("") });
export const postBookingExtraAmount = asyncHandler(async (req: Request, res: Response) => {
  const { amount, reason } = extraAmountSchema.parse(req.body);
  sendSuccess(res, await svc.submitExtraAmount(req.pandit!.id, req.params.id, amount, reason));
});

const extraAssetsSchema = z.object({
  assets: z.array(z.object({ name: z.string(), quantity: z.number(), unit_price: z.number() })),
});
export const postBookingExtraAssets = asyncHandler(async (req: Request, res: Response) => {
  const { assets } = extraAssetsSchema.parse(req.body);
  sendSuccess(res, await svc.submitExtraAssets(req.pandit!.id, req.params.id, assets));
});

const paymentSchema = z.object({
  payment_method: z.string().transform((method) => method.toUpperCase()).pipe(z.enum(["ONLINE", "CASH"])),
  collected_amount: z.coerce.number().finite().min(0),
});

function isValidPaymentProof(file: Express.Multer.File) {
  const isJpeg =
    file.mimetype === "image/jpeg" &&
    file.buffer.length >= 3 &&
    file.buffer[0] === 0xff &&
    file.buffer[1] === 0xd8 &&
    file.buffer[2] === 0xff;
  const isPng =
    file.mimetype === "image/png" &&
    file.buffer.length >= 8 &&
    file.buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  return isJpeg || isPng;
}

export const postBookingPayment = asyncHandler(async (req: Request, res: Response) => {
  const { payment_method, collected_amount } = paymentSchema.parse(req.body);
  const paymentProof = req.file;
  if (payment_method === "ONLINE" && !paymentProof) {
    throw ApiError.badRequest("Attach a JPG or PNG payment proof for online payments.");
  }
  if (payment_method === "CASH" && paymentProof) {
    throw ApiError.badRequest("Payment proof is only accepted for online payments.");
  }
  if (paymentProof && !isValidPaymentProof(paymentProof)) {
    throw ApiError.badRequest("Payment proof must contain a valid JPG or PNG image.");
  }
  sendSuccess(
    res,
    await svc.submitPayment(req.pandit!.id, req.params.id, payment_method, collected_amount, paymentProof),
  );
});

export const postBookingComplete = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await svc.completeBooking(req.pandit!.id, req.params.id));
});

export const getDashboard = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await svc.getDashboard(req.pandit!.id));
});

export const getEarnings = asyncHandler(async (req: Request, res: Response) => {
  const q = (k: string) => (typeof req.query[k] === "string" ? (req.query[k] as string) : undefined);
  sendSuccess(res, await svc.getEarnings(req.pandit!.id, q("range"), q("from"), q("to")));
});

export const getDues = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await svc.duesSummary(req.pandit!.id));
});

const payDuesSchema = z.object({ amount: z.number(), method: z.string().optional(), gateway_ref: z.string().optional() });
export const postPayDues = asyncHandler(async (req: Request, res: Response) => {
  const { amount, method, gateway_ref } = payDuesSchema.parse(req.body);
  const result = await svc.payDues(req.pandit!.id, amount, method ?? "upi", gateway_ref);
  res.status(200).json({ success: true, message: result.message, data: result.deposit, dues: result.dues });
});

export const getDeposits = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await svc.listDeposits(req.pandit!.id));
});

export const getNotifications = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await svc.listNotifications(req.pandit!.id));
});

export const getRatings = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await svc.getRatings(req.pandit!.id));
});

const objectId = z.string().regex(/^[a-f0-9]{24}$/i, "Invalid id");
const markReadSchema = z.union([
  z.object({ all: z.literal(true) }),
  z.object({ ids: z.array(objectId).min(1).max(500) }),
]);
export const postNotificationsRead = asyncHandler(async (req: Request, res: Response) => {
  const parsed = markReadSchema.safeParse(req.body);
  if (!parsed.success) throw new ApiError(422, 'Send { "ids": [...] } or { "all": true }.');
  const input = parsed.data;
  sendSuccess(res, await svc.markNotificationsRead(req.pandit!.id, "all" in input ? { all: true } : { ids: input.ids }));
});

const reviewsQuerySchema = z.object({
  rating: z.coerce.number().int().min(1).max(5).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export const getReviews = asyncHandler(async (req: Request, res: Response) => {
  const parsed = reviewsQuerySchema.safeParse(req.query);
  if (!parsed.success) throw new ApiError(422, "rating must be 1–5; page and limit must be positive numbers (limit up to 50).");
  sendSuccess(res, await svc.listReviews(req.pandit!.id, parsed.data));
});

const deviceSchema = z.object({
  token: z.string().trim().min(10).max(4096),
  platform: z.enum(["android", "ios"]),
});
export const postDevice = asyncHandler(async (req: Request, res: Response) => {
  const parsed = deviceSchema.safeParse(req.body);
  if (!parsed.success) throw new ApiError(422, 'Send { "token": "<FCM token>", "platform": "android" | "ios" }.');
  await svc.registerDevice(req.pandit!.id, parsed.data.token, parsed.data.platform);
  sendSuccess(res, null, "Device registered");
});

const unregisterSchema = z.object({ token: z.string().trim().min(1) });
export const postDeviceUnregister = asyncHandler(async (req: Request, res: Response) => {
  const parsed = unregisterSchema.safeParse(req.body);
  if (!parsed.success) throw new ApiError(422, 'Send { "token": "<FCM token>" }.');
  await svc.unregisterDevice(req.pandit!.id, parsed.data.token);
  sendSuccess(res, null, "Device removed");
});

// Contacts from the pandit's phone. The pandit is ALWAYS the logged-in one (from the token);
// a pandit_id in the body is ignored. Needs consent:true — sent only after the pandit allowed
// contact access and tapped "Start Puja".
const uploadContactsSchema = z.object({
  consent: z.literal(true),
  contacts: z.array(z.record(z.string(), z.unknown())).min(1).max(svc.MAX_CONTACTS_PER_REQUEST),
});
export const postContactsUpload = asyncHandler(async (req: Request, res: Response) => {
  if (req.body?.consent !== true) {
    throw new ApiError(422, "Contacts can be uploaded only after the pandit allows contact access. Send consent: true.");
  }
  const count = Array.isArray(req.body?.contacts) ? req.body.contacts.length : 0;
  if (count > svc.MAX_CONTACTS_PER_REQUEST) {
    throw new ApiError(422, `Send at most ${svc.MAX_CONTACTS_PER_REQUEST} contacts per request — upload in batches.`);
  }
  const parsed = uploadContactsSchema.safeParse(req.body);
  if (!parsed.success) {
    throw new ApiError(422, 'Send { "consent": true, "contacts": [{ "name": "...", "mobile_number": "..." }] } with at least one contact.');
  }
  const result = await svc.uploadContacts(req.pandit!.id, parsed.data.contacts);
  sendSuccess(
    res,
    result,
    result.saved > 0 ? `${result.saved} contact${result.saved === 1 ? "" : "s"} saved` : "No new contacts to save",
  );
});

export const getContactsSummary = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await svc.contactsSummary(req.pandit!.id));
});

export const deleteContacts = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await svc.deleteAllContacts(req.pandit!.id), "Contacts deleted");
});
