import type { Request, Response } from "express";
import { z } from "zod";
import { asyncHandler } from "../../lib/async-handler.js";
import { sendSuccess } from "../../lib/api-response.js";
import { mobileSchema as mobileFieldSchema } from "../../lib/validators.js";
import {
  changePanditPassword,
  loginPandit,
  logoutPandit,
  refreshPanditSession,
  requestPanditPasswordReset,
  resetPanditPassword,
} from "./pandit-auth.service.js";

const loginSchema = z.object({ mobile_number: mobileFieldSchema, password: z.string().min(1) });

export const postLogin = asyncHandler(async (req: Request, res: Response) => {
  const { mobile_number, password } = loginSchema.parse(req.body);
  const result = await loginPandit(mobile_number, password, req.get("user-agent") ?? "");
  sendSuccess(res, result, "Login successful");
});

const refreshSchema = z.object({ refresh_token: z.string().min(1, "refresh_token is required") });

export const postRefresh = asyncHandler(async (req: Request, res: Response) => {
  const { refresh_token } = refreshSchema.parse(req.body);
  sendSuccess(res, await refreshPanditSession(refresh_token));
});

// Ends this phone's session server-side: the access token and the refresh
// token stop working immediately. Accepts the Bearer token (what the app
// sends today) and/or `refresh_token` in the body. Always 200.
export const postLogout = asyncHandler(async (req: Request, res: Response) => {
  const header = req.headers.authorization;
  const bearer = header?.startsWith("Bearer ") ? header.slice("Bearer ".length) : undefined;
  const bodyRefresh = typeof req.body?.refresh_token === "string" ? req.body.refresh_token : undefined;
  await logoutPandit([bearer, bodyRefresh]);
  sendSuccess(res, null, "Logged out");
});

const forgotPasswordSchema = z.object({ mobile_number: mobileFieldSchema });

export const postForgotPassword = asyncHandler(async (req: Request, res: Response) => {
  const { mobile_number } = forgotPasswordSchema.parse(req.body);
  await requestPanditPasswordReset(mobile_number);
  // Same reply whether or not the number is registered.
  sendSuccess(res, null, "OTP sent");
});

const resetPasswordSchema = z.object({
  mobile_number: mobileFieldSchema,
  otp: z.string().trim().min(4).max(6),
  new_password: z.string().min(6, "Password must be at least 6 characters"),
});

export const postResetPassword = asyncHandler(async (req: Request, res: Response) => {
  const { mobile_number, otp, new_password } = resetPasswordSchema.parse(req.body);
  await resetPanditPassword(mobile_number, otp, new_password);
  sendSuccess(res, null, "Password reset successfully. Please log in with your new password.");
});

const changePasswordSchema = z.object({
  current_password: z.string().min(1),
  new_password: z.string().min(6, "Password must be at least 6 characters"),
});

export const postChangePassword = asyncHandler(async (req: Request, res: Response) => {
  const { current_password, new_password } = changePasswordSchema.parse(req.body);
  await changePanditPassword(req.pandit!.id, current_password, new_password, req.pandit!.sessionId);
  sendSuccess(res, null, "Password updated successfully.");
});
