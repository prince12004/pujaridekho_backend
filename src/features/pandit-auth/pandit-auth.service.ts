import bcrypt from "bcryptjs";
import { ApiError } from "../../lib/api-error.js";
import { requestOtp, consumeOtp } from "../../lib/otp.js";
import {
  issuePanditTokenPair,
  refreshPanditTokens,
  revokeAllPanditSessions,
  revokePanditSession,
  sessionIdOf,
} from "../../lib/pandit-tokens.js";
import { PanditModel } from "../../models/pandit.model.js";
import { ReviewModel } from "../../models/review.model.js";
import { BookingModel } from "../../models/booking.model.js";
import { toPanditProfileJson } from "../../lib/pandit-app-presenters.js";

const MAX_LOGIN_FAILURES = 5;
const LOCK_MINUTES = 15;

async function presentPandit(panditId: string) {
  const pandit = await PanditModel.findById(panditId);
  if (!pandit) throw ApiError.notFound("Pandit account not found");
  const [reviewCount, activeBooking] = await Promise.all([
    ReviewModel.countDocuments({ entityType: "pandit", entityId: pandit._id, status: "approved" }),
    BookingModel.exists({ pandit: pandit._id, "panditExecution.startedAt": { $ne: null }, "panditExecution.completedAt": null }),
  ]);
  return toPanditProfileJson(pandit, { reviewCount, hasActiveBooking: Boolean(activeBooking) });
}

/** Rejects passwords that are too short or trivially guessable. */
export function assertStrongPassword(password: string, mobile?: string) {
  const weak =
    password.length < 6 ||
    /^(.)\1+$/.test(password) ||
    ["123456", "1234567", "12345678", "123456789", "654321", "password", "qwerty", "pandit", "pujari", "abcdef"].includes(password.toLowerCase()) ||
    (mobile && password.includes(mobile.slice(-6)));
  if (weak) {
    throw new ApiError(422, "Choose a stronger password: at least 6 characters, not 123456 or your mobile number.", {
      new_password: ["Password is too weak"],
    });
  }
}

export async function loginPandit(mobile: string, password: string, userAgent = "") {
  const pandit = await PanditModel.findOne({ mobile }).select("+passwordHash +loginFailedCount +loginLockedUntil");
  if (!pandit || !pandit.passwordHash) {
    throw ApiError.unauthorized("Incorrect mobile number or password.");
  }
  if (pandit.loginLockedUntil && pandit.loginLockedUntil.getTime() > Date.now()) {
    const minutes = Math.ceil((pandit.loginLockedUntil.getTime() - Date.now()) / 60000);
    throw new ApiError(429, `Too many wrong attempts. Try again in ${minutes} minute${minutes === 1 ? "" : "s"} or reset your password.`);
  }
  if (pandit.accountStatus !== "active") {
    throw ApiError.forbidden("This account has been deactivated. Please contact PujariDekho support.");
  }

  const isValid = await bcrypt.compare(password, pandit.passwordHash);
  if (!isValid) {
    const failures = (pandit.loginFailedCount ?? 0) + 1;
    await PanditModel.updateOne(
      { _id: pandit._id },
      failures >= MAX_LOGIN_FAILURES
        ? { $set: { loginFailedCount: 0, loginLockedUntil: new Date(Date.now() + LOCK_MINUTES * 60000) } }
        : { $set: { loginFailedCount: failures } },
    );
    throw ApiError.unauthorized("Incorrect mobile number or password.");
  }
  if (pandit.loginFailedCount || pandit.loginLockedUntil) {
    await PanditModel.updateOne({ _id: pandit._id }, { $set: { loginFailedCount: 0, loginLockedUntil: null } });
  }

  const { token, refreshToken } = await issuePanditTokenPair(pandit._id.toString(), userAgent);
  const profile = await presentPandit(pandit._id.toString());
  // snake_case to match the Flutter app's AuthRepository, which reads
  // data['token'] / data['refresh_token'] / data['pandit'] directly.
  return { token, refresh_token: refreshToken, pandit: profile };
}

export async function refreshPanditSession(refreshToken: string) {
  return refreshPanditTokens(refreshToken, async (id) =>
    Boolean(await PanditModel.exists({ _id: id, accountStatus: "active" })),
  );
}

/** Ends the session behind the access token (and/or refresh token). Never fails. */
export async function logoutPandit(tokens: (string | undefined)[]) {
  const sids = new Set(tokens.filter((t): t is string => !!t).map(sessionIdOf).filter((s): s is string => !!s));
  await Promise.all([...sids].map(revokePanditSession));
}

export async function requestPanditPasswordReset(mobile: string) {
  const pandit = await PanditModel.findOne({ mobile });
  if (!pandit) {
    // Don't reveal whether a mobile number is registered.
    return { expiresAt: new Date(Date.now() + 5 * 60 * 1000) };
  }
  return requestOtp(mobile, "pandit_reset_password");
}

export async function resetPanditPassword(mobile: string, otp: string, newPassword: string) {
  assertStrongPassword(newPassword, mobile);
  const pandit = await PanditModel.findOne({ mobile });
  // Same reply as a wrong OTP, so the endpoint doesn't reveal registered numbers.
  if (!pandit) throw new ApiError(422, "No active OTP request found — please request a new OTP");

  try {
    await consumeOtp(mobile, "pandit_reset_password", otp);
  } catch (err) {
    throw new ApiError(422, err instanceof ApiError ? err.message : "Incorrect OTP. Please request a new one.");
  }

  pandit.passwordHash = await bcrypt.hash(newPassword, 10);
  await pandit.save();
  await PanditModel.updateOne({ _id: pandit._id }, { $set: { loginFailedCount: 0, loginLockedUntil: null } });
  // Someone else may know the old password — sign out every phone.
  await revokeAllPanditSessions(pandit._id.toString());
}

export async function changePanditPassword(panditId: string, currentPassword: string, newPassword: string, keepSessionId: string | null) {
  const pandit = await PanditModel.findById(panditId).select("+passwordHash");
  if (!pandit) throw ApiError.notFound("Pandit account not found");
  if (!pandit.passwordHash || !(await bcrypt.compare(currentPassword, pandit.passwordHash))) {
    // 422, not 401: a 401 makes the app treat the session as expired.
    throw new ApiError(422, "Current password is incorrect.", { current_password: ["Incorrect password"] });
  }
  assertStrongPassword(newPassword, pandit.mobile);
  pandit.passwordHash = await bcrypt.hash(newPassword, 10);
  await pandit.save();
  // Keep this phone logged in; end every other session.
  await revokeAllPanditSessions(panditId, keepSessionId);
}
