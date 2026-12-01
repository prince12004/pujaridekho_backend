import jwt from "jsonwebtoken";
import { Types } from "mongoose";
import { env } from "../config/env.js";
import { ApiError } from "./api-error.js";
import { PanditSessionModel } from "../models/pandit-session.model.js";

const ACCESS_TOKEN_TTL = "12h";
const REFRESH_TOKEN_TTL = "30d";
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;

interface PanditTokenPayload {
  sub: string;
  type: "access" | "refresh";
  /** Session id. Tokens issued before sessions existed have none. */
  sid?: string;
}

function sign(panditId: string, sid: string, type: PanditTokenPayload["type"]) {
  return jwt.sign({ sub: panditId, type, sid } satisfies PanditTokenPayload, env.PANDIT_JWT_SECRET, {
    expiresIn: type === "access" ? ACCESS_TOKEN_TTL : REFRESH_TOKEN_TTL,
  });
}

export function verifyPanditAccessToken(token: string) {
  const payload = jwt.verify(token, env.PANDIT_JWT_SECRET) as PanditTokenPayload;
  if (payload.type !== "access") throw new Error("Not an access token");
  return payload;
}

/** Reads a token's session id even if the token has expired (signature still checked). */
export function sessionIdOf(token: string): string | null {
  try {
    const payload = jwt.verify(token, env.PANDIT_JWT_SECRET, { ignoreExpiration: true }) as PanditTokenPayload;
    return payload.sid && Types.ObjectId.isValid(payload.sid) ? payload.sid : null;
  } catch {
    return null;
  }
}

export async function isSessionActive(sid: string, panditId: string) {
  return Boolean(
    await PanditSessionModel.exists({ _id: sid, pandit: panditId, revokedAt: null, expiresAt: { $gt: new Date() } }),
  );
}

/** Starts a new session (login) and returns its token pair. */
export async function issuePanditTokenPair(panditId: string, userAgent = "") {
  const session = await PanditSessionModel.create({
    pandit: panditId,
    expiresAt: new Date(Date.now() + REFRESH_TTL_MS),
    userAgent: userAgent.slice(0, 300),
  });
  const sid = session._id.toString();
  return { token: sign(panditId, sid, "access"), refreshToken: sign(panditId, sid, "refresh") };
}

/**
 * Exchanges a refresh token for a new access token and a new 30-day refresh
 * token. 401 when the token is invalid/expired or its session was ended
 * (logout, password reset) — the app then logs the pandit out.
 */
export async function refreshPanditTokens(refreshToken: string, isPanditActive: (id: string) => Promise<boolean>) {
  let payload: PanditTokenPayload;
  try {
    payload = jwt.verify(refreshToken, env.PANDIT_JWT_SECRET) as PanditTokenPayload;
  } catch {
    throw ApiError.unauthorized("Session expired. Please log in again.");
  }
  if (payload.type !== "refresh") throw ApiError.unauthorized("Session expired. Please log in again.");
  if (!(await isPanditActive(payload.sub))) throw ApiError.unauthorized("Session expired. Please log in again.");

  // Refresh tokens from before sessions existed: move them onto a session once.
  if (!payload.sid) {
    const { token, refreshToken: next } = await issuePanditTokenPair(payload.sub);
    return { token, refresh_token: next };
  }

  const session = await PanditSessionModel.findOneAndUpdate(
    { _id: payload.sid, pandit: payload.sub, revokedAt: null, expiresAt: { $gt: new Date() } },
    { $set: { expiresAt: new Date(Date.now() + REFRESH_TTL_MS), lastRefreshedAt: new Date() } },
  );
  if (!session) throw ApiError.unauthorized("Session expired. Please log in again.");
  return { token: sign(payload.sub, payload.sid, "access"), refresh_token: sign(payload.sub, payload.sid, "refresh") };
}

export async function revokePanditSession(sid: string) {
  await PanditSessionModel.updateOne({ _id: sid, revokedAt: null }, { $set: { revokedAt: new Date() } });
}

/** Ends every session of a pandit, optionally keeping one (the phone that changed the password). */
export async function revokeAllPanditSessions(panditId: string, exceptSid?: string | null) {
  await PanditSessionModel.updateMany(
    { pandit: panditId, revokedAt: null, ...(exceptSid ? { _id: { $ne: exceptSid } } : {}) },
    { $set: { revokedAt: new Date() } },
  );
}
