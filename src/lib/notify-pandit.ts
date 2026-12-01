import { logger } from "../config/logger.js";
import { PanditNotificationModel, type PANDIT_NOTIFICATION_TYPES } from "../models/pandit-notification.model.js";
import { sendPushToPandit } from "./push.js";

/**
 * The one place pandit-app notifications are created:
 *   1) saved to the in-app feed (GET /pandit/notifications)
 *   2) pushed to the pandit's registered phones (FCM), unless push: false
 * Push payload: notification {title, body} + data {type: "NEW_BOOKING", booking_id}
 * so a tap opens the booking. Never throws.
 */
export async function notifyPandit(entry: {
  pandit: string;
  type: (typeof PANDIT_NOTIFICATION_TYPES)[number];
  title: string;
  body: string;
  booking?: string | null;
  push?: boolean;
}) {
  try {
    await PanditNotificationModel.create({
      pandit: entry.pandit,
      type: entry.type,
      title: entry.title,
      body: entry.body,
      booking: entry.booking ?? null,
    });
    if (entry.push === false) return;
    void sendPushToPandit(entry.pandit, {
      type: entry.type.toUpperCase(),
      title: entry.title,
      message: entry.body,
      data: entry.booking ? { booking_id: entry.booking } : {},
    });
  } catch (err) {
    logger.error("Pandit notification failed", { panditId: entry.pandit, message: err instanceof Error ? err.message : String(err) });
  }
}

/** "Ganesh Puja at 10:00 AM today" / "… on 5 Dec 2026". */
export function bookingWhen(poojaDate?: Date | null, poojaTime?: string | null) {
  if (!poojaDate) return poojaTime ? ` at ${poojaTime}` : "";
  const ist = (d: Date) => new Date(d.getTime() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
  const day = ist(new Date(poojaDate));
  const today = ist(new Date());
  const tomorrow = ist(new Date(Date.now() + 24 * 3600 * 1000));
  const dateText =
    day === today
      ? "today"
      : day === tomorrow
        ? "tomorrow"
        : `on ${new Date(poojaDate).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" })}`;
  return `${poojaTime ? ` at ${poojaTime}` : ""} ${dateText}`;
}
