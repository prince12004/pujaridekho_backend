import { Router } from "express";
import { requireAdminAuth, requirePermission } from "../../middlewares/admin-auth.js";
import { PERMISSIONS } from "../../lib/permissions.js";
import { getReviews, getReviewsForBooking, patchReviewStatus, postReviewForBooking, removeReview } from "./admin-reviews.controller.js";

export const adminReviewsRouter = Router();

adminReviewsRouter.use(requireAdminAuth, requirePermission(PERMISSIONS.REVIEWS_MANAGE));

adminReviewsRouter.get("/", getReviews);
adminReviewsRouter.get("/booking/:bookingId", getReviewsForBooking);
adminReviewsRouter.post("/booking/:bookingId", postReviewForBooking);
adminReviewsRouter.patch("/:id", patchReviewStatus);
adminReviewsRouter.delete("/:id", removeReview);
