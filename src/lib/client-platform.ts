import type { Request } from "express";
import { createHash, timingSafeEqual } from "node:crypto";
import { env } from "../config/env.js";
import type { CouponPlatform } from "../models/coupon.model.js";

const safeEqual = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * Which client is calling. A browser can send any header it likes, so an app is
 * only believed when it also presents the secret app key (APP_CLIENT_KEY on the
 * server). Everything else is the website.
 */
export function resolveClientPlatform(req: Request): CouponPlatform {
  const claimed = String(req.headers["x-client-platform"] ?? "").toLowerCase();
  const key = String(req.headers["x-app-key"] ?? "");
  const keys = (env.APP_CLIENT_KEY ?? "").split(",").map((k) => k.trim()).filter(Boolean);
  if (!key || !keys.some((k) => safeEqual(k, key))) return "website";
  if (claimed === "android") return "android_app";
  if (claimed === "ios") return "ios_app";
  return "website";
}

/**
 * The app's device id, hashed. Only an app that presented the secret app key is
 * believed: a browser-supplied id would be trivial to change. Returns null for the
 * website or when the app sent no usable id.
 */
export function resolveClientDevice(req: Request): string | null {
  if (resolveClientPlatform(req) === "website") return null;
  const id = String(req.headers["x-device-id"] ?? "").trim();
  if (id.length < 8 || id.length > 128 || !/^[\w.:-]+$/.test(id)) return null;
  return createHash("sha256").update(`pd-device:${id}`).digest("hex");
}
