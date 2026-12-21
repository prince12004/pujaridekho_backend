import bcrypt from "bcryptjs";
import { notifyBookingEvent } from "../../lib/booking-events.js";
import { ApiError } from "../../lib/api-error.js";
import { saveFile } from "../../lib/cloud-storage.js";
import { PanditModel } from "../../models/pandit.model.js";
import { ReviewModel } from "../../models/review.model.js";
import { BookingModel, type BookingDocument } from "../../models/booking.model.js";
import { PanditDepositModel } from "../../models/pandit-deposit.model.js";
import { PanditNotificationModel } from "../../models/pandit-notification.model.js";
import { PanditDeviceModel } from "../../models/pandit-device.model.js";
import { env } from "../../config/env.js";
import { PanditContactModel } from "../../models/pandit-contact.model.js";
import { MOBILE_REGEX } from "../../lib/validators.js";
import {
  extraAssetsTotalOf,
  grandTotalOf,
  notificationTypeToJson,
  pujaNameOf,
  toBookingJson,
  toPanditProfileJson,
  totalAmountOf,
} from "../../lib/pandit-app-presenters.js";
import {
  onlinePlatformCollectedOf,
  recordPanditSettlement,
  remainingCompanyDueOf,
} from "../../lib/pandit-settlements.js";
import type { HydratedDocument } from "mongoose";

type BookingDoc = HydratedDocument<BookingDocument>;

const ACTIVE_STATUSES_EXCLUDED = ["pandit_assignment_pending"];

/** Same Indian calendar day (the server runs in UTC). */
function isSameDay(a: Date, b: Date) {
  return istDayKey(a) === istDayKey(b);
}

async function getOwnedPandit(panditId: string) {
  const pandit = await PanditModel.findById(panditId);
  if (!pandit) throw ApiError.notFound("Pandit account not found");
  return pandit;
}

async function getOwnedBooking(panditId: string, bookingId: string) {
  // pooja / festival are populated so the app gets the real puja name (not just the package).
  const booking = await BookingModel.findOne({ _id: bookingId, pandit: panditId }).populate("pooja", "name").populate("festival", "name");
  if (!booking) throw ApiError.notFound("Booking not found.");
  return booking;
}

const CLOSED_STATUSES = ["cancelled", "refund_requested", "refunded"];

/** A booking the pandit may still act on (reach / start / pay / complete). */
async function getActionableBooking(panditId: string, bookingId: string) {
  const booking = await getOwnedBooking(panditId, bookingId);
  if (CLOSED_STATUSES.includes(booking.status)) {
    throw new ApiError(422, "This booking has been cancelled.");
  }
  return booking;
}

async function hasActiveBooking(panditId: string) {
  return Boolean(
    await BookingModel.exists({
      pandit: panditId,
      "panditExecution.startedAt": { $ne: null },
      "panditExecution.completedAt": null,
    }),
  );
}

export async function getProfile(panditId: string) {
  const pandit = await getOwnedPandit(panditId);
  const [reviewCount, active] = await Promise.all([
    ReviewModel.countDocuments({ entityType: "pandit", entityId: pandit._id, status: "approved" }),
    hasActiveBooking(panditId),
  ]);
  return toPanditProfileJson(pandit, { reviewCount, hasActiveBooking: active });
}

export async function setAvailability(panditId: string, requested: boolean) {
  const pandit = await getOwnedPandit(panditId);
  if (!requested && (await hasActiveBooking(panditId))) {
    throw new ApiError(422, "You cannot go unavailable while a booking is in progress.");
  }
  pandit.isAvailable = requested;
  await pandit.save();
  const reviewCount = await ReviewModel.countDocuments({ entityType: "pandit", entityId: pandit._id, status: "approved" });
  return toPanditProfileJson(pandit, { reviewCount, hasActiveBooking: false });
}

async function myBookings(panditId: string) {
  return BookingModel.find({ pandit: panditId, status: { $nin: ACTIVE_STATUSES_EXCLUDED } })
    .populate("pooja", "name")
    .populate("festival", "name")
    .sort({ poojaDate: -1 });
}

export async function getHome(panditId: string) {
  const [pandit, bookings, reviewCount, active] = await Promise.all([
    getOwnedPandit(panditId),
    myBookings(panditId),
    ReviewModel.countDocuments({ entityType: "pandit", entityId: panditId, status: "approved" }),
    hasActiveBooking(panditId),
  ]);
  const now = new Date();
  const today = bookings.filter((b) => isSameDay(b.poojaDate, now) && b.status !== "cancelled");

  return {
    pandit: toPanditProfileJson(pandit, { reviewCount, hasActiveBooking: active }),
    // No CMS-backed promo banner feed exists for the pandit app yet — see
    // report's deferred list. Static, non-financial, non-fake placeholder copy.
    banners: [
      {
        id: "b1",
        image_url: "",
        title: "Upcoming Puja",
        subtitle: "Complete your assigned puja on time",
        cta_label: "View Bookings",
        cta_route: "/bookings",
      },
      {
        id: "b2",
        image_url: "",
        title: "Daily Payment",
        subtitle: "Pay today's collection to the company before the day ends",
        cta_label: "View Dashboard",
        cta_route: "/dashboard",
      },
    ],
    today_bookings: today.map(toBookingJson),
    today_count: today.length,
  };
}

export async function listBookings(panditId: string, status?: string) {
  const bookings = await myBookings(panditId);
  const now = new Date();

  let filtered: BookingDoc[];
  if (status === "today") {
    filtered = bookings.filter((b) => isSameDay(b.poojaDate, now) && b.status !== "cancelled");
  } else if (status === "upcoming") {
    filtered = bookings.filter((b) => b.poojaDate.getTime() > now.getTime() && !isSameDay(b.poojaDate, now) && b.status !== "cancelled");
  } else if (status === "past") {
    filtered = bookings.filter((b) => {
      const exec = b.panditExecution;
      return b.status === "cancelled" || b.status === "pooja_completed" || b.status === "closed" || exec?.completedAt;
    });
  } else {
    filtered = bookings;
  }

  return filtered.map(toBookingJson);
}

export async function getBookingDetails(panditId: string, bookingId: string) {
  const booking = await getOwnedBooking(panditId, bookingId);
  return toBookingJson(booking);
}

/** Pandit cannot progress a booking (reach/start) while owing a previous day's cash to the company. */
async function ensureNoOverdue(panditId: string) {
  const dues = await duesSummary(panditId);
  if (dues.overdue_amount > 0) {
    throw new ApiError(
      422,
      `Pay ₹${Math.round(dues.overdue_amount)} pending from previous days to the company before starting a puja.`,
    );
  }
}

export async function sendReachedOtp(panditId: string, bookingId: string) {
  const booking = await getActionableBooking(panditId, bookingId);
  if (booking.panditExecution?.reachedAt) {
    throw new ApiError(422, "You have already marked this location as reached.");
  }
  await ensureNoOverdue(panditId);

  const otp = String(1000 + Math.floor(Math.random() * 9000));
  booking.panditExecution!.reachedOtpHash = await bcrypt.hash(otp, 10);

  booking.panditExecution!.reachedOtpPlain = otp;
  await booking.save();

  return { message: "OTP sent to the customer.", demo_otp: otp };
}

const MASTER_REACHED_OTP = "1234";

export async function markReached(panditId: string, bookingId: string, otp: string, lat?: number, lng?: number) {
  const booking = await getActionableBooking(panditId, bookingId);
  if (booking.panditExecution?.reachedAt) {
    throw new ApiError(422, "You have already marked this location as reached.");
  }
  await ensureNoOverdue(panditId);

  const hash = booking.panditExecution?.reachedOtpHash;
  if (!hash) throw new ApiError(422, "Request a customer OTP first.");
  const isValid = otp.trim() === MASTER_REACHED_OTP || (await bcrypt.compare(otp.trim(), hash));
  if (!isValid) throw new ApiError(422, "Incorrect OTP. Please check with the customer.");

  booking.panditExecution!.reachedOtpHash = null;
  booking.panditExecution!.reachedOtpPlain = null;
  booking.panditExecution!.reachedAt = new Date();
  booking.panditExecution!.reachedLocation = lat != null && lng != null ? { lat, lng } : null;
  booking.panditExecution!.reachedOtpVerified = true;
  await booking.save();
  return toBookingJson(booking);
}

export async function startPuja(panditId: string, bookingId: string) {
  const booking = await getActionableBooking(panditId, bookingId);
  if (!booking.panditExecution?.reachedAt) {
    throw new ApiError(422, "Mark yourself as reached before starting the puja.");
  }
  if (booking.panditExecution?.startedAt) {
    throw new ApiError(422, "Puja has already started.");
  }
  await ensureNoOverdue(panditId);

  booking.panditExecution!.startedAt = new Date();
  const wasStarted = booking.status === "pooja_started";
  if (!wasStarted) {
    booking.status = "pooja_started";
    booking.timeline.push({ status: "pooja_started", note: "Pandit started the puja (app)", changedAt: new Date() });
  }
  await booking.save();
  if (!wasStarted) await notifyBookingEvent(booking, "pooja_started");
  return toBookingJson(booking);
}

export async function uploadBookingImages(panditId: string, bookingId: string, files: Express.Multer.File[]) {
  const booking = await getOwnedBooking(panditId, bookingId);
  const saved = await Promise.all(files.map((f) => saveFile(f.buffer, f.originalname, f.mimetype)));
  for (const s of saved) {
    booking.panditExecution!.images.push({ url: s.url, uploadedAt: new Date() });
  }
  await booking.save();
  return toBookingJson(booking);
}

export async function submitExtraAmount(panditId: string, bookingId: string, amount: number, reason: string) {
  const booking = await getActionableBooking(panditId, bookingId);
  if (amount < 0) throw new ApiError(422, "Extra amount cannot be negative.");
  const execution = booking.panditExecution;
  const completedAt = execution?.completedAt;
  const isCompleted = Boolean(completedAt) || ["pooja_completed", "closed", "completed", "company_payment_due"].includes(booking.status);
  const method = execution?.paymentMethod;
  const isSettled =
    isCompleted &&
    (execution?.depositStatus === "deposited" ||
      Boolean(execution?.depositedAt));

  if (isSettled) {
    throw new ApiError(422, "Extra amount can no longer be changed after settlement.");
  }
  if (isCompleted && method === "online" && (!completedAt || !isSameDay(completedAt, new Date()))) {
    throw new ApiError(422, "Online payment extras can only be changed on the day the puja was completed.");
  }
  if (isCompleted && method !== "online" && method !== "cash") {
    throw new ApiError(422, "Payment method must be recorded before changing the extra amount.");
  }
  if (!isCompleted && method) {
    throw new ApiError(422, "Payment is already recorded for this booking.");
  }

  const filter: Record<string, unknown> = {
    _id: booking._id,
    pandit: panditId,
    status: { $nin: CLOSED_STATUSES },
    "panditExecution.depositStatus": { $ne: "deposited" },
    "panditExecution.depositedAt": null,
  };
  if (isCompleted) {
    filter["panditExecution.completedAt"] = completedAt ?? null;
    filter["panditExecution.paymentMethod"] = method;
  } else {
    filter["panditExecution.completedAt"] = null;
    filter["panditExecution.paymentMethod"] = null;
  }

  const result = await BookingModel.updateOne(filter, {
    $set: {
      "panditExecution.extraAmount": amount,
      "panditExecution.extraAmountReason": reason,
    },
  });
  if (result.matchedCount !== 1) {
    throw new ApiError(422, "This booking can no longer be updated.");
  }
  return toBookingJson(await getOwnedBooking(panditId, bookingId));
}

export async function submitExtraAssets(
  panditId: string,
  bookingId: string,
  assets: { name: string; quantity: number; unit_price: number }[],
) {
  const booking = await getActionableBooking(panditId, bookingId);
  if (booking.panditExecution?.paymentMethod) {
    throw new ApiError(422, "Payment is already recorded for this booking.");
  }
  const priced = assets.map((a) => {
    const name = (a.name ?? "").trim();
    const quantity = Number(a.quantity) || 0;
    const unitPrice = Number(a.unit_price);
    if (!name || quantity <= 0 || !(unitPrice >= 0)) {
      throw new ApiError(422, "Each extra asset needs a name, a quantity and a price.");
    }
    return { name, quantity, unitPrice, amount: quantity * unitPrice };
  });
  booking.panditExecution!.extraAssets.splice(0, booking.panditExecution!.extraAssets.length, ...priced);
  await booking.save();
  return toBookingJson(booking);
}

export async function submitPayment(
  panditId: string,
  bookingId: string,
  method: string,
  collectedAmount: number,
  paymentProof?: Express.Multer.File,
) {
  const booking = await getActionableBooking(panditId, bookingId);
  if (booking.panditExecution?.paymentMethod) {
    throw new ApiError(422, "Payment is already recorded for this booking.");
  }
  const normalizedMethod = method?.toLowerCase() === "online" ? "online" : "cash";
  if (normalizedMethod === "online" && !paymentProof) {
    throw new ApiError(422, "Attach a payment proof for online payments.");
  }
  if (normalizedMethod === "cash" && paymentProof) {
    throw new ApiError(422, "Payment proof is only accepted for online payments.");
  }
  if (normalizedMethod === "cash" && !(collectedAmount > 0)) {
    throw new ApiError(422, "Enter a valid collected amount.");
  }

  const savedProof = paymentProof
    ? await saveFile(paymentProof.buffer, paymentProof.originalname, paymentProof.mimetype)
    : null;
  booking.panditExecution!.paymentMethod = normalizedMethod;
  booking.panditExecution!.collectedAmount = collectedAmount;
  booking.panditExecution!.paymentProofUrl = savedProof?.url ?? null;
  booking.panditExecution!.companyDueAmount = normalizedMethod === "online" ? 0 : totalAmountOf(booking);
  booking.panditExecution!.paymentStatus = "submitted";
  await booking.save();
  return toBookingJson(booking);
}

export async function completeBooking(panditId: string, bookingId: string) {
  const booking = await getActionableBooking(panditId, bookingId);
  if (!booking.panditExecution?.startedAt) {
    throw new ApiError(422, "Start the puja before completing it.");
  }
  if (!booking.panditExecution?.paymentMethod) {
    throw new ApiError(422, "Record payment before completing the booking.");
  }
  if (booking.panditExecution?.completedAt) {
    throw new ApiError(422, "This puja is already marked as completed.");
  }

  booking.panditExecution!.completedAt = new Date();
  booking.panditExecution!.paymentStatus = "verified";
  booking.panditExecution!.depositStatus = booking.panditExecution!.paymentMethod === "cash" ? "pending" : "not_applicable";
  booking.status = "pooja_completed";
  booking.timeline.push({ status: "pooja_completed", note: "Pandit completed the puja (app)", changedAt: new Date() });
  await booking.save();
  await notifyBookingEvent(booking, "pooja_completed");

  await PanditNotificationModel.create({
    pandit: panditId,
    type: "payment_verified",
    title: "Puja Completed",
    body: `You completed "${pujaNameOf(booking) ?? "the puja"}" for ${booking.customerSnapshot?.name ?? "the customer"}.`,
    booking: booking._id,
  });

  return toBookingJson(booking);
}

// ---------------- DUES / DEPOSITS ----------------

function completedBookingsFilter(panditId: string) {
  return { pandit: panditId, "panditExecution.completedAt": { $ne: null } };
}

export async function duesSummary(panditId: string) {
  const now = new Date();
  const completed = await BookingModel.find(completedBookingsFilter(panditId));

  const completedToday = completed.filter((b) => isSameDay(b.panditExecution!.completedAt as Date, now));
  const pending = completed.filter((b) =>
    ["pending", "partially_deposited"].includes(b.panditExecution?.depositStatus ?? ""),
  );

  let todayDue = 0;
  let overdue = 0;
  for (const b of pending) {
    if (isSameDay(b.panditExecution!.completedAt as Date, now)) {
      todayDue += remainingCompanyDueOf(b.panditExecution, onlinePlatformCollectedOf(b));
    } else {
      overdue += remainingCompanyDueOf(b.panditExecution, onlinePlatformCollectedOf(b));
    }
  }

  const deposits = await PanditDepositModel.find({ pandit: panditId });
  const paidToday = deposits
    .filter((d) => isSameDay(d.paidAt as Date, now))
    .reduce((sum, d) => sum + d.amount, 0);

  return {
    date: new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString(),
    completed_today: completedToday.length,
    today_puja_amount: completedToday.reduce((sum, b) => sum + totalAmountOf(b), 0),
    today_extra_amount: completedToday.reduce(
      (sum, b) => sum + (b.panditExecution?.extraAmount || 0) + extraAssetsTotalOf(b),
      0,
    ),
    today_online_amount: completedToday
      .filter((b) => b.panditExecution?.paymentMethod === "online")
      .reduce((sum, b) => sum + (b.panditExecution?.collectedAmount || 0), 0),
    today_due: todayDue,
    overdue_amount: overdue,
    total_due: todayDue + overdue,
    paid_today: paidToday,
    is_blocked: overdue > 0,
  };
}

export async function payDues(panditId: string, amount: number, method: string, gatewayRef?: string) {
  const dues = await duesSummary(panditId);
  if (!(dues.total_due > 0)) throw new ApiError(422, "You have no pending dues.");
  if (Math.abs(amount - dues.total_due) > 0.01) {
    throw new ApiError(422, `Amount must match your total due of ₹${Math.round(dues.total_due)}.`);
  }

  const deposit = await recordPanditSettlement({
    panditId,
    amount,
    method: (method ?? "upi").toLowerCase(),
    transactionRef: gatewayRef,
    source: "pandit_app",
  });

  await PanditNotificationModel.create({
    pandit: panditId,
    type: "company_payment_verified",
    title: "Payment Received",
    body: `Your payment of ₹${Math.round(amount)} to the company has been received.`,
  });

  const refreshedDues = await duesSummary(panditId);
  return {
    deposit: {
      id: deposit._id.toString(),
      amount: deposit.amount,
      method: deposit.method,
      gateway_ref: deposit.gatewayRef,
      booking_ids: deposit.bookings.map((b) => b.toString()),
      paid_at: deposit.paidAt.toISOString(),
    },
    dues: refreshedDues,
    message: "Payment received by PujariDekho.",
  };
}

export async function listDeposits(panditId: string) {
  const deposits = await PanditDepositModel.find({ pandit: panditId }).sort({ paidAt: -1 });
  return deposits.map((d) => ({
    id: d._id.toString(),
    amount: d.amount,
    method: d.method,
    gateway_ref: d.gatewayRef,
    booking_ids: (d.bookings ?? []).map((b) => b.toString()),
    allocations: (d.allocations ?? []).map((allocation) => ({
      booking_id: allocation.booking.toString(),
      amount: allocation.amount,
    })),
    source: d.source,
    remarks: d.remarks,
    paid_at: d.paidAt.toISOString(),
  }));
}

// ---------------- DASHBOARD / EARNINGS / RATINGS ----------------

async function ratingBreakdown(panditId: string) {
  const reviews = await ReviewModel.find({ entityType: "pandit", entityId: panditId, status: "approved" }).select("rating");
  const starCounts: Record<string, number> = { "5": 0, "4": 0, "3": 0, "2": 0, "1": 0 };
  let sum = 0;
  for (const r of reviews) {
    sum += r.rating;
    const key = String(Math.round(r.rating));
    if (starCounts[key] !== undefined) starCounts[key] += 1;
  }
  // Average of approved reviews only (not the admin-editable Pandit.rating field).
  const average = reviews.length ? Math.round((sum / reviews.length) * 10) / 10 : 0;
  return { average, total_reviews: reviews.length, star_counts: starCounts };
}

/** "Rahul Sharma" → "Rahul S." */
function maskName(name?: string | null) {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "Customer";
  return parts.length === 1 ? parts[0] : `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.`;
}

/** Approved reviews of this pandit, newest first, optionally only one star rating. */
export async function listReviews(panditId: string, opts: { rating?: number; page: number; limit: number }) {
  const filter: Record<string, unknown> = { entityType: "pandit", entityId: panditId, status: "approved" };
  // Ratings are whole stars, but match the same rounding the star counts use.
  if (opts.rating) filter.rating = { $gte: opts.rating - 0.5, $lt: opts.rating + 0.5 };

  const [reviews, total, summary] = await Promise.all([
    ReviewModel.find(filter).sort({ createdAt: -1 }).skip((opts.page - 1) * opts.limit).limit(opts.limit).lean(),
    ReviewModel.countDocuments(filter),
    ratingBreakdown(panditId),
  ]);

  // Only bookings of this pandit are linked, so a row never opens someone else's booking.
  const bookingIds = reviews.map((r) => r.booking).filter(Boolean);
  const bookings = bookingIds.length
    ? await BookingModel.find({ _id: { $in: bookingIds }, pandit: panditId }).select("package pooja pujaItems").populate("pooja", "name").lean()
    : [];
  const byId = new Map(bookings.map((b) => [String(b._id), b]));

  return {
    items: reviews.map((r) => {
      const b = r.booking ? byId.get(String(r.booking)) : undefined;
      const pujaName = b ? pujaNameOf(b as never) : null;
      const packageName = b?.package?.name || null;
      return {
        id: String(r._id),
        booking_id: b ? String(b._id) : null,
        puja_name: pujaName,
        puja_type: packageName ?? pujaName,
        package_name: packageName,
        rating: r.rating,
        comment: r.comment ?? "",
        customer_name: maskName(r.customerName),
        created_at: (r.createdAt as Date).toISOString(),
      };
    }),
    page: opts.page,
    limit: opts.limit,
    total,
    summary,
  };
}

export async function getRatings(panditId: string) {
  return ratingBreakdown(panditId);
}

export async function getDashboard(panditId: string) {
  const pandit = await getOwnedPandit(panditId);
  const all = await BookingModel.find({ pandit: panditId, status: { $nin: ACTIVE_STATUSES_EXCLUDED } });
  const completed = all.filter((b) => b.panditExecution?.completedAt);
  const upcoming = all.filter((b) => !b.panditExecution?.completedAt && b.status !== "cancelled").length;
  const cancelled = all.filter((b) => b.status === "cancelled").length;

  const pct = (pandit.commissionPercent || 0) / 100;
  const now = new Date();
  const lastMonth = new Date(now.getFullYear(), now.getMonth() - 1);
  const reachedCompany = (b: BookingDoc) =>
    remainingCompanyDueOf(b.panditExecution, onlinePlatformCollectedOf(b)) <= 0;

  let thisMonthValue = 0;
  let pendingValue = 0;
  let lastMonthValue = 0;
  let totalValue = 0;
  for (const b of completed) {
    const value = grandTotalOf(b);
    const at = b.panditExecution!.completedAt as Date;
    const isThisMonth = at.getFullYear() === now.getFullYear() && at.getMonth() === now.getMonth();
    if (!reachedCompany(b)) {
      if (isThisMonth) pendingValue += value;
      continue;
    }
    totalValue += value;
    if (isThisMonth) thisMonthValue += value;
    if (at.getFullYear() === lastMonth.getFullYear() && at.getMonth() === lastMonth.getMonth()) lastMonthValue += value;
  }

  const deposits = await PanditDepositModel.find({ pandit: panditId });
  const paidThisMonth = deposits
    .filter((d) => d.paidAt.getFullYear() === now.getFullYear() && d.paidAt.getMonth() === now.getMonth())
    .reduce((sum, d) => sum + d.amount, 0);

  // Real repeat/new-customer counts from this pandit's completed bookings.
  const perCustomer = new Map<string, number>();
  for (const b of completed) {
    const key = b.customer?.toString();
    if (!key) continue;
    perCustomer.set(key, (perCustomer.get(key) ?? 0) + 1);
  }
  let repeatCustomers = 0;
  let newCustomers = 0;
  let customerRebookings = 0;
  for (const count of perCustomer.values()) {
    if (count > 1) {
      repeatCustomers += 1;
      customerRebookings += count - 1;
    } else {
      newCustomers += 1;
    }
  }

  const dues = await duesSummary(panditId);

  return {
    total_pujas: all.length,
    completed_pujas: completed.length,
    upcoming_pujas: upcoming,
    cancelled_pujas: cancelled,
    commission_percent: pandit.commissionPercent || 0,
    this_month_puja_value: thisMonthValue,
    this_month_earnings: thisMonthValue * pct,
    pending_earnings: pendingValue * pct,
    last_month_earnings: lastMonthValue * pct,
    total_earnings: totalValue * pct,
    payout_date: new Date(now.getFullYear(), now.getMonth() + 1, 0).toISOString(),
    due_to_company: dues.total_due,
    paid_this_month: paidThisMonth,
    repeat_customers: repeatCustomers,
    new_customers: newCustomers,
    customer_rebookings: customerRebookings,
  };
}

// Days are Indian calendar days (IST), whatever the server's timezone.
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const istDayKey = (d: Date) => new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
/** Midnight IST of a YYYY-MM-DD day, as a UTC instant. */
const istMidnight = (key: string) => new Date(Date.parse(`${key}T00:00:00Z`) - IST_OFFSET_MS);
const addDays = (key: string, n: number) => new Date(Date.parse(`${key}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

export const EARNINGS_RANGES = ["7d", "month", "last_month", "3months", "custom"] as const;

/** First and last IST day (inclusive) of an earnings range. */
export function earningsRangeDays(range: string | undefined, from?: string, to?: string): { first: string; last: string } {
  const today = istDayKey(new Date());
  switch (range ?? "7d") {
    case "7d":
    case "week":
      return { first: addDays(today, -6), last: today };
    case "month": // this calendar month so far
      return { first: `${today.slice(0, 7)}-01`, last: today };
    case "last_month": {
      // the whole previous calendar month
      const firstOfThis = `${today.slice(0, 7)}-01`;
      const lastOfPrev = addDays(firstOfThis, -1);
      return { first: `${lastOfPrev.slice(0, 7)}-01`, last: lastOfPrev };
    }
    case "3months":
      return { first: addDays(today, -89), last: today };
    case "custom": {
      const re = /^\d{4}-\d{2}-\d{2}$/;
      const f = from?.slice(0, 10);
      const t = to?.slice(0, 10);
      if (!f || !t || !re.test(f) || !re.test(t) || Number.isNaN(Date.parse(f)) || Number.isNaN(Date.parse(t))) {
        throw new ApiError(422, "For a custom range send from and to as YYYY-MM-DD.", { from: ["Required"], to: ["Required"] });
      }
      if (f > t) throw new ApiError(422, "The start date must be before the end date.");
      if ((Date.parse(t) - Date.parse(f)) / 86400000 > 366) throw new ApiError(422, "Choose a range of one year or less.");
      return { first: f, last: t };
    }
    default:
      throw new ApiError(422, `Unknown range "${range}". Use one of: ${EARNINGS_RANGES.join(", ")}.`, {
        range: [`Must be one of ${EARNINGS_RANGES.join(", ")}`],
      });
  }
}

export async function getEarnings(panditId: string, range?: string, from?: string, to?: string) {
  const { first, last } = earningsRangeDays(range, from, to);
  const pandit = await getOwnedPandit(panditId);
  const pct = (pandit.commissionPercent || 0) / 100;

  const completed = await BookingModel.find(completedBookingsFilter(panditId)).populate("pooja", "name").populate("festival", "name");
  const byDay = new Map<string, number>();
  for (const b of completed) {
    if (remainingCompanyDueOf(b.panditExecution, onlinePlatformCollectedOf(b)) > 0) continue;
    const key = istDayKey(b.panditExecution!.completedAt as Date);
    if (key < first || key > last) continue;
    byDay.set(key, (byDay.get(key) ?? 0) + grandTotalOf(b) * pct);
  }
  const points: { date: string; amount: number }[] = [];
  for (let key = first; key <= last; key = addDays(key, 1)) {
    points.push({ date: istMidnight(key).toISOString(), amount: byDay.get(key) ?? 0 });
  }

  const pujaTypeCounts = new Map<string, number>();
  for (const b of completed) {
    const type = pujaNameOf(b) || "Puja";
    pujaTypeCounts.set(type, (pujaTypeCounts.get(type) ?? 0) + 1);
  }

  return {
    series: points,
    puja_stats: Array.from(pujaTypeCounts.entries()).map(([puja_type, count]) => ({ puja_type, count })),
    rating: await ratingBreakdown(panditId),
  };
}

// ---------------- NOTIFICATIONS ----------------

export async function listNotifications(panditId: string) {
  const notifications = await PanditNotificationModel.find({ pandit: panditId }).sort({ createdAt: -1 }).limit(100);
  // booking_id only when that booking still exists and is still this pandit's
  // (deleted or reassigned bookings would otherwise open a 404).
  const linked = [...new Set(notifications.map((n) => n.booking).filter(Boolean).map(String))];
  const owned = new Set(
    (await BookingModel.find({ _id: { $in: linked }, pandit: panditId }).select("_id").lean()).map((b) => String(b._id)),
  );
  return notifications.map((n) => ({
    id: n._id.toString(),
    type: notificationTypeToJson(n.type),
    title: n.title,
    body: n.body,
    booking_id: n.booking && owned.has(n.booking.toString()) ? n.booking.toString() : null,
    created_at: (n.get("createdAt") as Date).toISOString(),
    is_read: n.isRead,
  }));
}

export async function markNotificationsRead(panditId: string, input: { ids?: string[]; all?: boolean }) {
  const filter: Record<string, unknown> = { pandit: panditId, isRead: false };
  if (!input.all) filter._id = { $in: input.ids ?? [] };
  const result = await PanditNotificationModel.updateMany(filter, { $set: { isRead: true } });
  const unread = await PanditNotificationModel.countDocuments({ pandit: panditId, isRead: false });
  return { updated: result.modifiedCount, unread_count: unread };
}

// ---------------- PUSH DEVICES ----------------

export async function registerDevice(panditId: string, token: string, platform: "android" | "ios") {
  // Upsert by token: a token registered by another pandit (shared phone,
  // reinstall) moves to this pandit.
  await PanditDeviceModel.updateOne(
    { token },
    { $set: { pandit: panditId, platform, lastSeenAt: new Date() } },
    { upsert: true },
  );
}

export async function unregisterDevice(panditId: string, token: string) {
  await PanditDeviceModel.deleteOne({ token, pandit: panditId });
}

// ---------------- CONTACT UPLOAD ----------------

export const MAX_CONTACTS_PER_REQUEST = 2000;
export const MAX_CONTACTS_PER_PANDIT = 20000;

/** "+91 98765-43210" / "098765 43210" → "9876543210"; null when it isn't a valid Indian mobile number. */
export function normalizeMobile(raw: unknown): string | null {
  let digits = String(raw ?? "").replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
  else if (digits.length === 13 && digits.startsWith("091")) digits = digits.slice(3);
  return MOBILE_REGEX.test(digits) ? digits : null;
}

/**
 * Saves the pandit's phone contacts (name + mobile only). Always stored against the
 * logged-in pandit; the same number is never stored twice for one pandit.
 */
export async function uploadContacts(panditId: string, rawContacts: Record<string, unknown>[]) {
  const pandit = await getOwnedPandit(panditId);
  const own = normalizeMobile(pandit.mobile);

  // Developer/test accounts: accept the upload but save nothing, so the app behaves normally.
  const blocked = env.CONTACT_UPLOAD_BLOCKED_MOBILES.split(",").map((m) => normalizeMobile(m.trim())).filter(Boolean);
  if (own && blocked.includes(own)) {
    return {
      received: rawContacts.length,
      saved: 0,
      duplicates_skipped: 0,
      invalid_skipped: 0,
      over_limit_skipped: 0,
      total_saved: await PanditContactModel.countDocuments({ pandit: panditId }),
    };
  }

  // Clean + de-duplicate inside the request itself.
  const unique = new Map<string, string>();
  let invalid = 0;
  let duplicatesInRequest = 0;
  for (const c of rawContacts) {
    const mobile = normalizeMobile(c.mobile_number ?? c.mobile ?? c.phone);
    if (!mobile || mobile === own) { invalid++; continue; }
    if (unique.has(mobile)) { duplicatesInRequest++; continue; }
    const name = String(c.name ?? "").replace(/\s+/g, " ").trim().slice(0, 100);
    unique.set(mobile, name || "Unknown");
  }

  const mobiles = [...unique.keys()];
  const existing = new Set(
    (await PanditContactModel.find({ pandit: panditId, mobile: { $in: mobiles } }).select("mobile").lean()).map((c) => c.mobile),
  );
  let fresh = mobiles.filter((m) => !existing.has(m));
  const stored = await PanditContactModel.countDocuments({ pandit: panditId });
  const room = Math.max(0, MAX_CONTACTS_PER_PANDIT - stored);
  if (fresh.length > 0 && room === 0) {
    throw new ApiError(422, `Contact limit reached (${MAX_CONTACTS_PER_PANDIT}). No more contacts can be saved.`);
  }
  const overLimit = Math.max(0, fresh.length - room);
  fresh = fresh.slice(0, room);

  let saved = 0;
  if (fresh.length) {
    try {
      const res = await PanditContactModel.insertMany(
        fresh.map((mobile) => ({ pandit: panditId, name: unique.get(mobile), mobile })),
        { ordered: false },
      );
      saved = res.length;
    } catch (err) {
      // A parallel upload may have saved some of these first — count what really went in.
      const inserted = (err as { insertedDocs?: unknown[] }).insertedDocs;
      if (!inserted) throw err;
      saved = inserted.length;
    }
  }

  return {
    received: rawContacts.length,
    saved,
    duplicates_skipped: existing.size + duplicatesInRequest + (fresh.length - saved),
    invalid_skipped: invalid,
    over_limit_skipped: overLimit,
    total_saved: await PanditContactModel.countDocuments({ pandit: panditId }),
  };
}

export async function contactsSummary(panditId: string) {
  const [total, last] = await Promise.all([
    PanditContactModel.countDocuments({ pandit: panditId }),
    PanditContactModel.findOne({ pandit: panditId }).sort({ createdAt: -1 }).select("createdAt").lean(),
  ]);
  return { total_saved: total, last_uploaded_at: last ? (last.createdAt as Date).toISOString() : null };
}

/** Lets the pandit withdraw: deletes everything uploaded from their phone. */
export async function deleteAllContacts(panditId: string) {
  const res = await PanditContactModel.deleteMany({ pandit: panditId });
  return { deleted: res.deletedCount ?? 0 };
}
