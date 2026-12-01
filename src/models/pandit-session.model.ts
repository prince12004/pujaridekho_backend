import { Schema, model, type InferSchemaType } from "mongoose";

// One login of the pandit app on one phone. Access and refresh tokens carry
// the session id (`sid`), so logout / password reset can end a session
// server-side instead of waiting for the JWT to expire.
const panditSessionSchema = new Schema(
  {
    pandit: { type: Schema.Types.ObjectId, ref: "Pandit", required: true, index: true },
    revokedAt: { type: Date, default: null },
    // Pushed forward on every refresh; MongoDB removes the session afterwards.
    expiresAt: { type: Date, required: true },
    lastRefreshedAt: { type: Date, default: null },
    userAgent: { type: String, default: "" },
  },
  { timestamps: true },
);

panditSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export type PanditSessionDocument = InferSchemaType<typeof panditSessionSchema>;
export const PanditSessionModel = model("PanditSession", panditSessionSchema);
