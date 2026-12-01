import fs from "node:fs";
import admin from "firebase-admin";
import { env } from "../config/env.js";
import { logger } from "../config/logger.js";
import { DeviceModel } from "../models/device.model.js";
import { PanditDeviceModel } from "../models/pandit-device.model.js";

// Firebase Cloud Messaging, one Firebase project per mobile app:
//   user   → customer app, FIREBASE_SERVICE_ACCOUNT
//   pandit → pandit app,   FIREBASE_PANDIT_SERVICE_ACCOUNT
// An FCM token only works with the project of the app that created it, so there
// is no fallback between the two. Initialised lazily; when a project isn't
// configured its sends are a no-op that reports 0 sent.
export type PushProject = "user" | "pandit";

const firebaseApps: Record<PushProject, string> = {
  user: "pujaridekho-user",
  pandit: "pujaridekho-pandit",
};

const messaging: Partial<Record<PushProject, admin.messaging.Messaging | null>> = {};

function getMessaging(project: PushProject = "user"): admin.messaging.Messaging | null {
  if (messaging[project] !== undefined) return messaging[project] ?? null;
  const raw = (project === "user" ? env.FIREBASE_SERVICE_ACCOUNT : env.FIREBASE_PANDIT_SERVICE_ACCOUNT)?.trim();
  if (!raw) {
    const variable = project === "user" ? "FIREBASE_SERVICE_ACCOUNT" : "FIREBASE_PANDIT_SERVICE_ACCOUNT";
    logger.warn(`${variable} is not set — ${project} push notifications are disabled (in-app notifications still work).`);
    messaging[project] = null;
    return null;
  }
  try {
    const json = raw.startsWith("{") ? raw : fs.readFileSync(raw, "utf8");
    const serviceAccount = JSON.parse(json);
    const appName = firebaseApps[project];
    const app =
      admin.apps.find((candidate) => candidate?.name === appName) ??
      admin.initializeApp({ credential: admin.credential.cert(serviceAccount) }, appName);
    messaging[project] = app.messaging();
    logger.info(`${project} push notifications enabled (Firebase project ${serviceAccount.project_id})`);
  } catch (err) {
    logger.error(`Could not initialise ${project} Firebase — push notifications are disabled`, {
      // A JSON parse error message can quote the file's text (the private key) — never log it.
      message: err instanceof SyntaxError ? "The service account is not valid JSON" : err instanceof Error ? err.message : String(err),
    });
    messaging[project] = null;
  }
  return messaging[project] ?? null;
}

export function isPushConfigured(project: PushProject = "user") {
  return getMessaging(project) !== null;
}

export interface PushPayload {
  /** Android notification channel (default "bookings"). */
  channelId?: string;
  type: string;
  title: string;
  message: string;
  link?: string;
  imageUrl?: string;
  data?: Record<string, unknown>;
}

const BATCH_SIZE = 500; // FCM multicast limit
const DEAD_TOKEN_CODES = new Set(["messaging/registration-token-not-registered", "messaging/invalid-registration-token"]);

/** Sends to the given FCM tokens in batches of 500 and removes dead tokens. */
export async function sendPushToTokens(tokens: string[], payload: PushPayload, project: PushProject = "user") {
  const fcm = getMessaging(project);
  const unique = [...new Set(tokens.filter(Boolean))];
  if (!fcm || unique.length === 0) return { sent: 0, failed: 0, configured: !!fcm };

  // FCM data values must all be strings.
  const data: Record<string, string> = { type: payload.type, link: payload.link ?? "" };
  for (const [k, v] of Object.entries(payload.data ?? {})) {
    if (v !== undefined && v !== null) data[k] = typeof v === "string" ? v : JSON.stringify(v);
  }

  let sent = 0;
  let failed = 0;
  for (let i = 0; i < unique.length; i += BATCH_SIZE) {
    const batch = unique.slice(i, i + BATCH_SIZE);
    try {
      const res = await fcm.sendEachForMulticast({
        tokens: batch,
        notification: { title: payload.title, body: payload.message, ...(payload.imageUrl ? { imageUrl: payload.imageUrl } : {}) },
        data,
        android: { priority: "high", notification: { channelId: payload.channelId ?? "bookings", sound: "default" } },
        apns: { payload: { aps: { sound: "default" } }, ...(payload.imageUrl ? { fcmOptions: { imageUrl: payload.imageUrl } } : {}) },
      });
      sent += res.successCount;
      failed += res.failureCount;
      const dead = res.responses
        .map((r, idx) => (r.error && DEAD_TOKEN_CODES.has(r.error.code) ? batch[idx] : null))
        .filter((t): t is string => !!t);
      if (dead.length) {
        if (project === "user") {
          await DeviceModel.deleteMany({ token: { $in: dead } });
        } else {
          await PanditDeviceModel.deleteMany({ token: { $in: dead } });
        }
      }
    } catch (err) {
      failed += batch.length;
      logger.error("Push batch failed", { message: err instanceof Error ? err.message : String(err) });
    }
  }
  return { sent, failed, configured: true };
}

/** Push to every device of one customer. Never throws. */
export async function sendPushToCustomer(customerId: string, payload: PushPayload) {
  try {
    const devices = await DeviceModel.find({ customer: customerId }).select("token").lean();
    return await sendPushToTokens(devices.map((d) => d.token), payload, "user");
  } catch (err) {
    logger.error("Push to customer failed", { customerId, message: err instanceof Error ? err.message : String(err) });
    return { sent: 0, failed: 0, configured: isPushConfigured("user") };
  }
}

/** Push to every phone a pandit has registered in the pandit app. Never throws. */
export async function sendPushToPandit(panditId: string, payload: PushPayload) {
  try {
    const devices = await PanditDeviceModel.find({ pandit: panditId }).select("token").lean();
    return await sendPushToTokens(devices.map((d) => d.token), payload, "pandit");
  } catch (err) {
    logger.error("Push to pandit failed", { panditId, message: err instanceof Error ? err.message : String(err) });
    return { sent: 0, failed: 0, configured: isPushConfigured("pandit") };
  }
}

/**
 * Checks that Firebase accepts a project's service account, without delivering
 * anything (dry run to a made-up token). Used by scripts/check-push.ts.
 */
export async function verifyPushCredentials(project: PushProject): Promise<{ ok: boolean; detail: string }> {
  const fcm = getMessaging(project);
  if (!fcm) return { ok: false, detail: "not configured (see the warning above)" };
  try {
    await fcm.send({ token: "invalid-test-token", notification: { title: "test" } }, true);
    return { ok: true, detail: "credentials accepted" };
  } catch (err) {
    const code = (err as { code?: string }).code ?? "unknown error";
    // "The token is invalid" means Firebase authenticated us and looked at it.
    const ok = code === "messaging/invalid-argument" || code === "messaging/invalid-registration-token";
    return { ok, detail: ok ? "credentials accepted" : code };
  }
}
