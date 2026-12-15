import { Router } from "express";
import { requirePanditAuth } from "../../middlewares/pandit-auth.js";
import { paymentProofUpload, upload } from "../../lib/upload.js";
import { ApiError } from "../../lib/api-error.js";
import { panditStoreRouter } from "../pandit-store/pandit-store.routes.js";
import type { NextFunction, Request, Response } from "express";
import {
  getBookingDetails,
  getBookings,
  deleteContacts,
  getContactsSummary,
  getDashboard,
  getDeposits,
  getDues,
  getEarnings,
  getHome,
  getNotifications,
  getProfile,
  getRatings,
  getReviews,
  postAvailability,
  postBookingComplete,
  postBookingExtraAmount,
  postBookingExtraAssets,
  postBookingImages,
  postBookingPayment,
  postBookingReached,
  postBookingReachedOtp,
  postBookingStart,
  postContactsUpload,
  postDevice,
  postDeviceUnregister,
  postNotificationsRead,
  postPayDues,
} from "./pandit-app.controller.js";

export const panditAppRouter = Router();

panditAppRouter.use(requirePanditAuth);

function handlePaymentProofUpload(req: Request, res: Response, next: NextFunction) {
  paymentProofUpload.single("payment_proof")(req, res, (error: unknown) => {
    if (!error) return next();
    const uploadError = error as { code?: string; message?: string };
    if (uploadError.code === "LIMIT_FILE_SIZE") {
      return next(ApiError.badRequest("Payment proof must be 5 MB or smaller."));
    }
    return next(ApiError.badRequest(uploadError.message ?? "Invalid payment proof upload."));
  });
}

panditAppRouter.get("/profile", getProfile);
panditAppRouter.post("/availability", postAvailability);

panditAppRouter.get("/home", getHome);

panditAppRouter.get("/bookings", getBookings);
panditAppRouter.get("/bookings/:id", getBookingDetails);
panditAppRouter.post("/bookings/:id/reached/otp", postBookingReachedOtp);
panditAppRouter.post("/bookings/:id/reached", postBookingReached);
panditAppRouter.post("/bookings/:id/start", postBookingStart);
panditAppRouter.post("/bookings/:id/images", upload.array("images", 10), postBookingImages);
panditAppRouter.post("/bookings/:id/extra-amount", postBookingExtraAmount);
panditAppRouter.post("/bookings/:id/extra-assets", postBookingExtraAssets);
panditAppRouter.post("/bookings/:id/payment", handlePaymentProofUpload, postBookingPayment);
panditAppRouter.post("/bookings/:id/complete", postBookingComplete);

panditAppRouter.get("/dashboard", getDashboard);
panditAppRouter.get("/earnings", getEarnings);
panditAppRouter.get("/dues", getDues);
panditAppRouter.post("/dues/pay", postPayDues);
panditAppRouter.get("/deposits", getDeposits);

panditAppRouter.get("/notifications", getNotifications);
panditAppRouter.post("/notifications/read", postNotificationsRead);
panditAppRouter.get("/ratings", getRatings);
panditAppRouter.get("/reviews", getReviews);

// Push notifications (FCM device tokens)
panditAppRouter.post("/devices", postDevice);
panditAppRouter.post("/devices/unregister", postDeviceUnregister);

// Contacts from the pandit's phone (after the pandit allowed access and tapped "Start Puja")
panditAppRouter.post("/contacts/upload", postContactsUpload);
panditAppRouter.get("/contacts", getContactsSummary);
panditAppRouter.delete("/contacts", deleteContacts);

// Pandit Store (catalogue, cart checkout, orders): /pandit/store/*
panditAppRouter.use("/store", panditStoreRouter);
