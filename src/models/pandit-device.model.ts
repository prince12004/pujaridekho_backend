import { Schema, model, type InferSchemaType } from "mongoose";

// A pandit's phone registered for push notifications (FCM token), from the
// pandit app. One document per token; a token moves to whichever pandit
// registered it last (shared phone, reinstall).
const panditDeviceSchema = new Schema(
  {
    pandit: { type: Schema.Types.ObjectId, ref: "Pandit", required: true, index: true },
    token: { type: String, required: true, unique: true, trim: true },
    platform: { type: String, enum: ["android", "ios"], required: true },
    lastSeenAt: { type: Date, default: Date.now },
  },
  { timestamps: true },
);

export type PanditDeviceDocument = InferSchemaType<typeof panditDeviceSchema>;
export const PanditDeviceModel = model("PanditDevice", panditDeviceSchema);
