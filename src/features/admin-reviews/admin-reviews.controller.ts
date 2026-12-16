import type { Request, Response } from "express";
import { z } from "zod";
import { asyncHandler } from "../../lib/async-handler.js";
import { sendSuccess } from "../../lib/api-response.js";
import { recordAuditLog } from "../../lib/audit.js";
import { addBookingReview, deleteReview, getBookingReviews, listReviews, updateReviewStatus } from "./admin-reviews.service.js";

export const getReviews = asyncHandler(async (req: Request, res: Response) => {
  const status = typeof req.query.status === "string" ? req.query.status : undefined;
  sendSuccess(res, await listReviews(status));
});

const statusSchema = z.object({ status: z.enum(["pending", "approved", "rejected"]) });

export const patchReviewStatus = asyncHandler(async (req: Request, res: Response) => {
  const { status } = statusSchema.parse(req.body);
  const review = await updateReviewStatus(req.params.id, status);
  await recordAuditLog(req, req.admin!, {
    action: "update",
    entityType: "Review",
    entityId: review._id.toString(),
    description: `Set review status to ${status}`,
  });
  sendSuccess(res, review, "Review updated");
});

export const removeReview = asyncHandler(async (req: Request, res: Response) => {
  await deleteReview(req.params.id);
  await recordAuditLog(req, req.admin!, {
    action: "delete",
    entityType: "Review",
    entityId: req.params.id,
    description: "Deleted review",
  });
  sendSuccess(res, null, "Review deleted");
});

export const getReviewsForBooking = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await getBookingReviews(req.params.bookingId));
});

const bookingReviewSchema = z.object({
  entityType: z.enum(["pooja", "festival", "pandit"]),
  entityId: z.string().min(1),
  rating: z.number().int().min(1).max(5),
  comment: z.string().trim().min(1, "Write what the customer said").max(1000),
  status: z.enum(["approved", "pending"]).default("approved"),
});

export const postReviewForBooking = asyncHandler(async (req: Request, res: Response) => {
  const input = bookingReviewSchema.parse(req.body);
  const { review, label, bookingCode } = await addBookingReview(req.params.bookingId, req.admin!.id, input);
  await recordAuditLog(req, req.admin!, {
    action: "create",
    entityType: "Review",
    entityId: review._id.toString(),
    description: `Added a ${input.rating}-star review for ${label} on booking ${bookingCode}`,
  });
  sendSuccess(res, review, "Review added", 201);
});
