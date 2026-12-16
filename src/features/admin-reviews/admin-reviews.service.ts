import { ApiError } from "../../lib/api-error.js";
import { ReviewModel } from "../../models/review.model.js";
import { BookingModel } from "../../models/booking.model.js";

const COMPLETED_BOOKING_STATUSES = ["pooja_completed", "closed"];

// What a booking can be reviewed for: each puja (or the festival) and the assigned pandit.
async function loadReviewableBooking(bookingId: string) {
  const booking = await BookingModel.findById(bookingId)
    .populate<{ pooja: { _id: unknown; name: string } | null }>("pooja", "name")
    .populate<{ festival: { _id: unknown; name: string } | null }>("festival", "name")
    .populate<{ pandit: { _id: unknown; fullName: string } | null }>("pandit", "fullName")
    .populate<{ customer: { _id: unknown; name: string } | null }>("customer", "name");
  if (!booking) throw ApiError.notFound("Booking not found");

  const targets = new Map<string, { entityType: "pooja" | "festival" | "pandit"; entityId: string; label: string }>();
  const add = (entityType: "pooja" | "festival" | "pandit", id: unknown, label: string) =>
    targets.set(`${entityType}:${String(id)}`, { entityType, entityId: String(id), label });

  // "Other" pujas typed by hand have no catalogue page, so there is nothing to review.
  for (const item of booking.pujaItems) if (item.pooja) add("pooja", item.pooja, item.name);
  if (booking.pooja) add("pooja", booking.pooja._id, booking.pooja.name);
  if (booking.festival) add("festival", booking.festival._id, booking.festival.name);
  if (booking.pandit) add("pandit", booking.pandit._id, booking.pandit.fullName);

  return { booking, targets: [...targets.values()] };
}

export async function getBookingReviews(bookingId: string) {
  const { booking, targets } = await loadReviewableBooking(bookingId);
  const reviews = await ReviewModel.find({ booking: booking._id }).sort({ createdAt: -1 });
  return { canAdd: COMPLETED_BOOKING_STATUSES.includes(booking.status), targets, reviews };
}

export async function addBookingReview(
  bookingId: string,
  adminId: string,
  input: { entityType: string; entityId: string; rating: number; comment: string; status: "approved" | "pending" },
) {
  const { booking, targets } = await loadReviewableBooking(bookingId);
  if (!COMPLETED_BOOKING_STATUSES.includes(booking.status)) {
    throw ApiError.badRequest("A review can be added only after the puja is completed");
  }
  const target = targets.find((t) => t.entityType === input.entityType && t.entityId === input.entityId);
  if (!target) throw ApiError.badRequest("This review does not match the booking");
  if (!booking.customer) throw ApiError.badRequest("This booking has no customer");
  if (await ReviewModel.exists({ booking: booking._id, entityType: target.entityType, entityId: target.entityId })) {
    throw ApiError.conflict("This booking already has a review for that");
  }

  const review = await ReviewModel.create({
    entityType: target.entityType,
    entityId: target.entityId,
    booking: booking._id,
    customer: booking.customer._id,
    customerName: booking.customer.name,
    rating: input.rating,
    comment: input.comment,
    status: input.status,
    source: "admin",
    addedBy: adminId,
  });
  return { review, label: target.label, bookingCode: booking.bookingId };
}

export async function listReviews(status?: string) {
  const filter: Record<string, unknown> = {};
  if (status) filter.status = status;
  return ReviewModel.find(filter).sort({ createdAt: -1 });
}

export async function updateReviewStatus(id: string, status: string) {
  const review = await ReviewModel.findById(id);
  if (!review) throw ApiError.notFound("Review not found");
  review.status = status as (typeof review)["status"];
  await review.save();
  return review;
}

export async function deleteReview(id: string) {
  const review = await ReviewModel.findById(id);
  if (!review) throw ApiError.notFound("Review not found");
  await review.deleteOne();
}
