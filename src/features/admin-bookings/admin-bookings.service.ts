import { releaseCouponForBooking } from "../coupons/coupon-engine.js";
import { CrmInquiryModel } from "../../models/crm-inquiry.model.js";
import { searchPattern } from "../../lib/search-regex.js";
import { istDateRange } from "../../lib/ist-range.js";
import { isValidObjectId } from "mongoose";
import { hasStatusNotification, notifyBookingEvent, onBookingStatusChange } from "../../lib/booking-events.js";
import { ApiError } from "../../lib/api-error.js";
import { notifyCustomer } from "../../lib/notify-customer.js";
import { BOOKING_STATUS_LABELS } from "../../lib/booking-status-labels.js";
import { BookingModel } from "../../models/booking.model.js";
import { PoojaModel } from "../../models/pooja.model.js";
import { FestivalModel } from "../../models/festival.model.js";
import { PanditSlotReservationModel } from "../../models/pandit-slot-reservation.model.js";
import { PanditNotificationModel } from "../../models/pandit-notification.model.js";
import { findOrCreateCustomerByMobile } from "../admin-customers/admin-customers.service.js";
import { ADVANCE_AMOUNT } from "../payments/payments.service.js";
import { generateReachedOtp } from "../../lib/otp.js";
import { createBookingWithUniqueId } from "../../lib/booking-id.js";
import { resolvePackagePrice } from "../../lib/pooja-pricing.js";

export { generateBookingId } from "../../lib/booking-id.js";

function computeFinalAmount(pricing: {
  packagePrice?: number;
  samagriCharges?: number;
  additionalCharges?: number;
  discount?: number;
  customDiscount?: number;
}): number {
  const packagePrice = pricing.packagePrice ?? 0;
  const samagriCharges = pricing.samagriCharges ?? 0;
  const additionalCharges = pricing.additionalCharges ?? 0;
  const discount = pricing.discount ?? 0;
  const customDiscount = pricing.customDiscount ?? 0;
  return Math.max(packagePrice + samagriCharges + additionalCharges - discount - customDiscount + ADVANCE_AMOUNT, 0);
}

function customerIdOf(booking: { customer: unknown }): string {
  const value = booking.customer as { _id?: { toString(): string } } | { toString(): string };
  if (value && typeof value === "object" && "_id" in value && value._id) return value._id.toString();
  return String(value);
}

// Same extraction as customerIdOf, generalized for any possibly-populated ref
// field (used below for the booking's `pandit`, which getBookingById
// populates). Returns null for an empty ref instead of stringifying it.
function refIdOf(value: unknown): string | null {
  if (!value) return null;
  if (typeof value === "object" && "_id" in (value as Record<string, unknown>)) {
    return String((value as { _id: unknown })._id);
  }
  return String(value);
}

export interface ListBookingsQuery {
  stage?: "confirmed" | "awaiting_payment";
  dateField?: "poojaDate" | "createdAt";
  from?: string;
  to?: string;
  page?: number;
  limit?: number;
  search?: string;
  status?: string;
  bookingChannel?: string;
  serviceType?: string;
  city?: string;
  pooja?: string;
  // Admin-facing payment state: paid | partially_paid | pending | unpaid | refunded.
  // "pending" = unpaid, customer was sent to the gateway, no result yet.
  paymentState?: string;
}

function escapeRegex(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Mobiles are stored as typed ("+91 98765 43210", "9876543210"), so a
// digits-only search matches with any non-digit characters in between.
function mobileSearchRegex(search: string) {
  const digits = search.replace(/\D/g, "");
  if (digits.length < 3 || /[a-z]/i.test(search)) return null;
  return digits.split("").join("\\D*");
}

// Distinct cities across bookings for the admin list filter. City is free
// text, so variants differing only in case/whitespace are merged.
export async function listBookingCities() {
  const cities = (await BookingModel.distinct("city")) as (string | null)[];
  const byKey = new Map<string, string>();
  for (const city of cities) {
    const name = city?.trim();
    if (name && !byKey.has(name.toLowerCase())) byKey.set(name.toLowerCase(), name);
  }
  return [...byKey.values()].sort((a, b) => a.localeCompare(b));
}

export async function listBookings(query: ListBookingsQuery) {
  const page = query.page && query.page > 0 ? query.page : 1;
  const limit = query.limit && query.limit > 0 ? query.limit : 20;

  const filter: Record<string, unknown> = {};
  if (query.status) filter.status = query.status;
  if (query.bookingChannel) filter.bookingChannel = query.bookingChannel;
  if (query.serviceType) filter.serviceType = query.serviceType;
  if (query.pooja && isValidObjectId(query.pooja)) filter.pooja = query.pooja;
  switch (query.paymentState) {
    case "paid":
    case "partially_paid":
    case "refunded":
      filter.paymentStatus = query.paymentState;
      break;
    case "pending":
      filter.paymentStatus = "unpaid";
      filter.lastPaymentAttemptStatus = "initiated";
      break;
    case "unpaid":
      filter.paymentStatus = "unpaid";
      filter.lastPaymentAttemptStatus = { $ne: "initiated" };
      break;
  }
  if (query.city?.trim()) filter.city = { $regex: `^\\s*${escapeRegex(query.city.trim())}\\s*$`, $options: "i" };
  // "confirmed" keeps unpaid online checkouts out of the bookings list; they are
  // listed separately until money arrives. Nothing is changed or removed.
  if (query.stage === "confirmed") filter.$nor = [{ status: "pending_payment", paymentStatus: "unpaid" }];
  if (query.stage === "awaiting_payment") filter.$and = [{ status: "pending_payment", paymentStatus: "unpaid" }];
  const range = istDateRange(query.from, query.to);
  if (range) filter[query.dateField === "createdAt" ? "createdAt" : "poojaDate"] = range;
  const search = query.search?.trim();
  if (search) {
    const text = escapeRegex(search);
    filter.$or = [
      { bookingId: { $regex: text, $options: "i" } },
      { "customerSnapshot.name": { $regex: text, $options: "i" } },
      { "customerSnapshot.mobile": { $regex: mobileSearchRegex(search) ?? text, $options: "i" } },
    ];
  }

  const [items, total] = await Promise.all([
    BookingModel.find(filter)
      .populate("pooja", "name slug")
      .populate("festival", "name slug")
      .populate("pandit", "fullName mobile")
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    BookingModel.countDocuments(filter),
  ]);

  return { items, total, page, limit, totalPages: Math.ceil(total / limit) };
}

export interface ConfirmedBookingsQuery {
  page?: number;
  limit?: number;
  from?: string;
  to?: string;
  search?: string;
}

export async function listConfirmedBookings(query: ConfirmedBookingsQuery) {
  const page = query.page && query.page > 0 ? query.page : 1;
  const limit = query.limit && query.limit > 0 ? query.limit : 20;

  const filter: Record<string, unknown> = { status: "booking_confirmed" };
  const dateRange: Record<string, Date> = {};
  if (query.from) dateRange.$gte = new Date(query.from);
  if (query.to) dateRange.$lte = new Date(query.to);
  if (Object.keys(dateRange).length > 0) filter.poojaDate = dateRange;
  if (query.search) {
    filter.$or = [
      { bookingId: { $regex: searchPattern(query.search), $options: "i" } },
      { "customerSnapshot.name": { $regex: searchPattern(query.search), $options: "i" } },
      { "customerSnapshot.mobile": { $regex: searchPattern(query.search), $options: "i" } },
    ];
  }

  const [items, total] = await Promise.all([
    BookingModel.find(filter)
      .populate("customer", "name mobile email")
      .populate("pooja", "name slug")
      .populate("festival", "name slug")
      .populate("pandit", "fullName mobile")
      .sort({ poojaDate: 1 })
      .skip((page - 1) * limit)
      .limit(limit),
    BookingModel.countDocuments(filter),
  ]);

  return { items, total, page, limit, totalPages: Math.ceil(total / limit) };
}

export async function getBookingById(id: string) {
  const booking = await BookingModel.findById(id)
    .populate({ path: "pooja", select: "name slug packages samagriTemplate", populate: { path: "samagriTemplate" } })
    .populate("festival", "name slug packages samagri")
    .populate("pandit", "fullName mobile")
    .populate("customer", "name mobile email");
  if (!booking) throw ApiError.notFound("Booking not found");
  return booking;
}

interface OfflineBookingInput {
  customer: { name: string; mobile: string; email?: string };
  serviceType: string;
  pooja?: string;
  festival?: string;
  package?: Record<string, unknown>;
  /** The selected pujas; price comes from the catalogue unless the admin agreed another one. */
  items?: PujaItemInput[];
  offlineRequestId?: string;
  selectedSamagri?: { name: string; price: number }[];
  address?: string;
  city?: string;
  landmark?: string;
  pincode?: string;
  gotra?: string;
  specialInstructions?: string;
  poojaDate: Date;
  poojaTime?: string;
  pandit?: string;
  pricing?: Record<string, unknown>;
  payments?: Record<string, unknown>[];
  bookingSource: string;
  referral?: Record<string, unknown>;
}

export interface PujaItemInput {
  pooja?: string;
  /** "Other": a puja that is not in the catalogue. */
  customName?: string;
  packageName?: string;
  quantity?: number;
  unitPrice?: number;
}

const normalizeName = (v?: string | null) => (v ?? "").trim().toLowerCase();

/** Checks every selected puja and package against the catalogue and prices them. */
async function buildPujaItems(inputs: PujaItemInput[], city?: string) {
  const items = [];
  let flags: { samagriIncluded?: boolean; dakshinaIncluded?: boolean } = {};
  for (const [index, input] of inputs.entries()) {
    const label = `Puja ${index + 1}`;
    if (input.customName) {
      const name = input.customName.trim().replace(/\s+/g, " ");
      const quantity = input.quantity ?? 1;
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) throw ApiError.badRequest(`${name}: quantity must be between 1 and 99`);
      // There is no catalogue price to fall back on, so the admin has to say what was agreed.
      if (input.unitPrice === undefined || !(input.unitPrice >= 0)) throw ApiError.badRequest(`${name}: enter the price`);
      items.push({ pooja: undefined, name, packageName: undefined, quantity, unitPrice: input.unitPrice, listPrice: undefined, subtotal: input.unitPrice * quantity });
      continue;
    }
    if (!isValidObjectId(input.pooja)) throw ApiError.badRequest(`${label}: the selected puja is invalid`);
    const pooja = await PoojaModel.findById(input.pooja).select("name status startingPrice packages").lean();
    if (!pooja || pooja.status !== "published") throw ApiError.badRequest(`${label}: the selected puja is not available`);

    const packages = pooja.packages ?? [];
    let listPrice = pooja.startingPrice ?? 0;
    let packageName: string | undefined;
    if (packages.length) {
      if (!input.packageName) throw ApiError.badRequest(`${pooja.name}: select a package`);
      const pkg = packages.find((p) => normalizeName(p.name) === normalizeName(input.packageName));
      if (!pkg) throw ApiError.badRequest(`${pooja.name}: the package "${input.packageName}" does not exist for this puja`);
      packageName = pkg.name;
      listPrice = resolvePackagePrice(pkg, city);
      if (index === 0) flags = { samagriIncluded: pkg.samagriIncluded, dakshinaIncluded: pkg.dakshinaIncluded };
    } else {
      packageName = "Standard";
    }

    const quantity = input.quantity ?? 1;
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) throw ApiError.badRequest(`${pooja.name}: quantity must be between 1 and 99`);
    const unitPrice = input.unitPrice ?? listPrice;
    if (!(unitPrice >= 0)) throw ApiError.badRequest(`${pooja.name}: enter a valid price`);
    items.push({ pooja: pooja._id, name: pooja.name, packageName, quantity, unitPrice, listPrice, subtotal: unitPrice * quantity });
  }
  return { items, flags };
}

export async function createOfflineBooking(input: OfflineBookingInput, adminId: string) {
  // The same form submitted twice returns the booking that was already made.
  if (input.offlineRequestId) {
    const existing = await BookingModel.findOne({ offlineRequestId: input.offlineRequestId });
    if (existing) return existing;
  }

  // Everything is checked before anything (including a new customer) is written.
  if (input.serviceType === "pooja" && !input.items?.length && !input.pooja) {
    throw ApiError.badRequest("Select at least one puja");
  }
  if (input.pooja && !input.items?.length) {
    const poojaExists = await PoojaModel.exists({ _id: input.pooja });
    if (!poojaExists) throw ApiError.badRequest("Selected pooja does not exist");
  }
  if (input.festival) {
    const festivalExists = await FestivalModel.exists({ _id: input.festival });
    if (!festivalExists) throw ApiError.badRequest("Selected festival does not exist");
  }
  const { items, flags } = await buildPujaItems(input.items ?? [], input.city);
  const itemsTotal = items.reduce((sum, i) => sum + i.subtotal, 0);
  const discount = (input.pricing?.discount as number | undefined) ?? 0;
  if (items.length && discount > itemsTotal) throw ApiError.badRequest("The discount can't be more than the total of the selected pujas");

  const reachedOtp = await generateReachedOtp();

  // Two submits for a brand-new number can both try to create the customer; the second then finds it.
  const customer = await findOrCreateCustomerByMobile(input.customer).catch((err: { code?: number }) => {
    if (err?.code === 11000) return findOrCreateCustomerByMobile(input.customer);
    throw err;
  });

  const totalPaid = (input.payments ?? []).reduce(
    (sum, p) => sum + (typeof p.amount === "number" ? p.amount : 0),
    0,
  );
  // With selected pujas the package price is their total (worked out here, not taken from the browser).
  const combinedPricing: Record<string, unknown> = { ...(input.pricing ?? {}), ...(items.length ? { packagePrice: itemsTotal } : {}) };
  const finalAmount = computeFinalAmount(combinedPricing);
  const advanceAmount = typeof input.pricing?.advanceAmount === "number" ? input.pricing.advanceAmount : 0;
  const pricing = {
    ...combinedPricing,
    finalAmount,
    remainingAmount: Math.max(finalAmount - advanceAmount, 0),
  };
  const paymentStatus = totalPaid <= 0 ? "unpaid" : totalPaid >= finalAmount && finalAmount > 0 ? "paid" : "partially_paid";

  const doc = {
    customer: customer._id,
    customerSnapshot: { name: customer.name, mobile: customer.mobile, email: customer.email },
    serviceType: input.serviceType,
    pooja: items[0]?.pooja ?? input.pooja,
    festival: input.festival,
    package: items.length ? { name: items[0].packageName ?? items[0].name, price: items[0].unitPrice, ...flags } : input.package,
    pujaItems: items,
    offlineRequestId: input.offlineRequestId,
    selectedSamagri: input.selectedSamagri ?? [],
    address: input.address,
    city: input.city,
    landmark: input.landmark,
    pincode: input.pincode,
    gotra: input.gotra,
    specialInstructions: input.specialInstructions,
    poojaDate: input.poojaDate,
    poojaTime: input.poojaTime,
    pandit: input.pandit ?? null,
    status: input.pandit ? "pandit_assigned" : "booking_confirmed",
    pricing,
    payments: input.payments ?? [],
    paymentStatus,
    bookingChannel: "offline",
    bookingSource: input.bookingSource,
    referral: input.referral,
    createdByAdmin: adminId,
    timeline: [{ status: "booking_confirmed", note: "Booking created by admin (offline)", changedBy: adminId }],
    panditExecution: { reachedOtpHash: reachedOtp.hash, reachedOtpPlain: reachedOtp.plain },
  };

  let created;
  try {
    created = await createBookingWithUniqueId(doc);
  } catch (err) {
    // Two copies of the same submit arriving together: the unique request id lets only one in.
    const existing = input.offlineRequestId ? await BookingModel.findOne({ offlineRequestId: input.offlineRequestId }) : null;
    if (existing) return existing;
    throw err;
  }
  if (input.pandit) await notifyBookingEvent(created, "pandit_assigned");
  return created;
}

export async function updateBookingStatus(id: string, status: string, note: string | undefined, adminId: string) {
  const booking = await getBookingById(id);
  const previousStatus = booking.status;
  booking.status = status as (typeof booking)["status"];
  booking.timeline.push({ status, note, changedBy: adminId as never, changedAt: new Date() });
  await booking.save();

  if (hasStatusNotification(status)) {
    await onBookingStatusChange(booking, previousStatus, status);
  } else if (previousStatus !== status) {
    await notifyCustomer({
      customer: customerIdOf(booking),
      type: "booking",
      title: "Booking status updated",
      message: `Booking ${booking.bookingId} is now "${BOOKING_STATUS_LABELS[status] ?? status}".`,
      link: `/account/bookings/${booking._id}`,
    });
  }

  return booking;
}

interface UpdateBookingDetailsInput {
  poojaDate?: Date;
  poojaTime?: string;
  address?: string;
  city?: string;
  landmark?: string;
  pincode?: string;
  gotra?: string;
  specialInstructions?: string;
  selectedSamagri?: { name: string; price: number }[];
  pricing?: {
    packagePrice?: number;
    marketPrice?: number;
    samagriCharges?: number;
    additionalCharges?: number;
    discount?: number;
    customDiscount?: number;
    finalAmount?: number;
    advanceAmount?: number;
    remainingAmount?: number;
  };
}

export async function updateBookingDetails(id: string, input: UpdateBookingDetailsInput, adminId: string) {
  const booking = await getBookingById(id);

  const { pricing, selectedSamagri, ...rest } = input;
  const scheduleChanged =
    (rest.poojaDate && new Date(rest.poojaDate).getTime() !== new Date(booking.poojaDate).getTime()) ||
    (rest.poojaTime !== undefined && rest.poojaTime !== booking.poojaTime);
  Object.assign(booking, rest);
  if (scheduleChanged) {
    booking.reminders = { dayBeforeSentAt: null, twoHourSentAt: null, paymentSentAt: booking.reminders?.paymentSentAt ?? null } as never;
  }

  if (selectedSamagri) {
    booking.selectedSamagri = selectedSamagri as never;
  }

  if (pricing || selectedSamagri) {
    // Whenever the admin changes which samagri items are attached, the
    // charge for them is re-derived from the item list rather than trusted
    // as a separately-entered number — keeps the two from drifting apart.
    const samagriCharges = selectedSamagri
      ? selectedSamagri.reduce((sum, item) => sum + item.price, 0)
      : undefined;
    Object.assign(booking.pricing, pricing, samagriCharges != null ? { samagriCharges } : {});
    // Bookings made of puja items: with several pujas (or quantities) the package price is always
    // their total; with a single one, editing the package price edits that item.
    const items = booking.pujaItems ?? [];
    if (items.length === 1 && items[0].quantity === 1 && pricing?.packagePrice != null) {
      items[0].unitPrice = pricing.packagePrice as number;
      items[0].subtotal = pricing.packagePrice as number;
      if (booking.package) booking.package.price = pricing.packagePrice as number;
    } else if (items.length) {
      booking.pricing!.packagePrice = items.reduce((sum, i) => sum + i.subtotal, 0);
    }
    booking.pricing.finalAmount = computeFinalAmount(booking.pricing);
    booking.pricing.remainingAmount = Math.max(
      booking.pricing.finalAmount - (booking.pricing.advanceAmount ?? 0),
      0,
    );
  }

  booking.timeline.push({
    status: booking.status,
    note: "Booking details updated by admin",
    changedBy: adminId as never,
    changedAt: new Date(),
  });

  await booking.save();
  return booking;
}

export async function assignPanditToBooking(id: string, panditId: string, adminId: string) {
  const booking = await getBookingById(id);
  const previousPanditId = refIdOf(booking.pandit);
  const isReassignment = Boolean(previousPanditId) && previousPanditId !== panditId;

  booking.pandit = panditId as never;
  booking.status = "pandit_assigned";
  booking.timeline.push({
    status: "pandit_assigned",
    note: isReassignment ? "Pandit reassigned by admin" : "Pandit assigned by admin",
    changedBy: adminId as never,
    changedAt: new Date(),
  });
  await booking.save();

  if (isReassignment) {
    // Admin assignment has no date/slot of its own to re-reserve, but the
    // previous pandit may still hold a CRM slot reservation tied to this
    // booking (e.g. originally assigned via the CRM) — drop it so the CRM
    // availability calendar doesn't keep showing them as booked for a slot
    // they're no longer on.
    await PanditSlotReservationModel.deleteMany({ booking: booking._id, pandit: previousPanditId });
  }

  await notifyBookingEvent(booking, "pandit_assigned");

  return booking;
}

export async function addBookingPayment(
  id: string,
  payment: { amount: number; method: string; status?: string; transactionRef?: string; notes?: string },
  adminId: string,
) {
  const booking = await getBookingById(id);
  booking.payments.push({ ...payment, recordedBy: adminId as never, recordedAt: new Date() });

  const totalPaid = booking.payments
    .filter((p) => p.status !== "failed")
    .reduce((sum, p) => sum + p.amount, 0);
  const finalAmount = booking.pricing?.finalAmount ?? 0;
  booking.paymentStatus = totalPaid <= 0 ? "unpaid" : totalPaid >= finalAmount && finalAmount > 0 ? "paid" : "partially_paid";

  await booking.save();

  await notifyCustomer({
    customer: customerIdOf(booking),
    type: "payment",
    title: "Payment recorded",
    message: `₹${payment.amount.toLocaleString("en-IN")} recorded for booking ${booking.bookingId}. Payment status: ${booking.paymentStatus.replace(/_/g, " ")}.`,
    link: `/account/bookings/${booking._id}`,
  });

  return booking;
}

export async function addBookingNote(id: string, note: string, adminId: string) {
  const booking = await getBookingById(id);
  booking.internalNotes.push({ note, addedBy: adminId as never, addedAt: new Date() });
  await booking.save();
  return booking;
}

// ---------------------------------------------------------------- Customer requests

/** Approve or reject a customer's cancellation request. */
export async function resolveCancelRequest(id: string, decision: "approve" | "reject", note: string | undefined, adminId: string) {
  const booking = await getBookingById(id);
  if (!booking.cancelRequest || booking.cancelRequest.status !== "requested") {
    throw ApiError.badRequest("This booking has no pending cancellation request");
  }
  booking.cancelRequest.status = decision === "approve" ? "approved" : "rejected";
  booking.cancelRequest.resolvedAt = new Date();
  booking.cancelRequest.resolutionNote = note;
  if (decision === "approve") {
    booking.status = "cancelled";
    booking.timeline.push({ status: "cancelled", note: note || "Cancellation request approved", changedBy: adminId as never, changedAt: new Date() });
  } else {
    booking.timeline.push({ status: booking.status, note: note || "Cancellation request rejected", changedBy: adminId as never, changedAt: new Date() });
  }
  await booking.save();
  if (decision === "approve") await releaseCouponForBooking(booking._id, "booking_cancelled");
  await notifyBookingEvent(booking, decision === "approve" ? "cancel_approved" : "cancel_rejected");
  return booking;
}

/** Approve (moves the puja to the requested date/time) or reject a reschedule request. */
export async function resolveRescheduleRequest(id: string, decision: "approve" | "reject", note: string | undefined, adminId: string) {
  const booking = await getBookingById(id);
  const request = booking.rescheduleRequest;
  if (!request || request.status !== "requested") {
    throw ApiError.badRequest("This booking has no pending reschedule request");
  }
  request.status = decision === "approve" ? "approved" : "rejected";
  request.resolvedAt = new Date();
  request.resolutionNote = note;
  if (decision === "approve") {
    booking.poojaDate = request.requestedDate;
    if (request.requestedTime) booking.poojaTime = request.requestedTime;
    // New schedule → the day-before / 2-hour reminders should fire again.
    booking.reminders = { dayBeforeSentAt: null, twoHourSentAt: null, paymentSentAt: booking.reminders?.paymentSentAt ?? null } as never;
    booking.timeline.push({
      status: booking.status,
      note: note || `Rescheduled to ${request.requestedDate.toISOString().slice(0, 10)}${request.requestedTime ? ` ${request.requestedTime}` : ""}`,
      changedBy: adminId as never,
      changedAt: new Date(),
    });
  } else {
    booking.timeline.push({ status: booking.status, note: note || "Reschedule request rejected", changedBy: adminId as never, changedAt: new Date() });
  }
  await booking.save();
  await notifyBookingEvent(booking, decision === "approve" ? "reschedule_approved" : "reschedule_rejected", { newDate: booking.poojaDate });
  return booking;
}

// ---------------------------------------------------------------- Delete

/**
 * Permanently deletes a booking that never took any money and whose puja was never
 * carried out — test bookings, duplicates, offline entries made by mistake. Anything
 * with a payment or a performed puja must be cancelled instead so the records stay.
 * Returns what was deleted (without the pandit's one-time codes) for the audit log.
 */
// An enquiry converted into the deleted booking goes back to open so it can be
// followed up or converted again; mirrored website records are closed.
async function releaseEnquiries(bookingId: string, requestId?: string | null) {
  const fromEnquiry = requestId?.startsWith("enquiry-");
  await CrmInquiryModel.updateMany(
    { websiteBookingId: bookingId },
    { $set: { status: fromEnquiry ? "inquiry" : "notConverted", updatedAt: new Date().toISOString() }, $unset: { websiteBookingId: 1 }, $inc: { version: 1 } },
  );
}

export async function deleteBooking(id: string) {
  const booking = await BookingModel.findById(id);
  if (!booking) throw ApiError.notFound("Booking not found");

  const reasons: string[] = [];
  if (booking.paymentStatus !== "unpaid" || (booking.payments?.length ?? 0) > 0) reasons.push("a payment has been recorded for it");
  const exec = booking.panditExecution;
  if (exec?.startedAt || exec?.completedAt || exec?.reachedAt || (exec?.collectedAmount ?? 0) > 0) {
    reasons.push("the pandit has already reached, started or completed the puja");
  }
  if (reasons.length) {
    throw ApiError.conflict(`${booking.bookingId} can't be deleted because ${reasons.join(" and ")}. Cancel it instead so the records are kept.`);
  }

  const snapshot = booking.toObject() as Record<string, unknown> & { panditExecution?: Record<string, unknown> };
  if (snapshot.panditExecution) {
    delete snapshot.panditExecution.reachedOtpHash;
    delete snapshot.panditExecution.reachedOtpPlain;
  }

  await Promise.all([
    BookingModel.deleteOne({ _id: booking._id }),
    PanditSlotReservationModel.deleteMany({ booking: booking._id }),
    // Pandit-app notifications keep their text but no longer link to the deleted booking.
    PanditNotificationModel.updateMany({ booking: booking._id }, { $set: { booking: null } }),
    releaseEnquiries(booking.bookingId, booking.offlineRequestId),
    releaseCouponForBooking(booking._id, "booking_deleted"),
  ]);
  return snapshot;
}
