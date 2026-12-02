import { Schema, model, type InferSchemaType } from "mongoose";

// A contact (name + mobile number) uploaded from a pandit's phone by the pandit
// app, after the pandit allowed contact access and tapped "Start Puja".
// One row per (pandit, mobile) — re-uploading the same contact never duplicates it.
const panditContactSchema = new Schema(
  {
    pandit: { type: Schema.Types.ObjectId, ref: "Pandit", required: true },
    name: { type: String, required: true, trim: true, maxlength: 100 },
    // 10-digit Indian mobile number, digits only (no +91 / spaces).
    mobile: { type: String, required: true, trim: true },
  },
  { timestamps: true },
);

panditContactSchema.index({ pandit: 1, mobile: 1 }, { unique: true });

export type PanditContactDocument = InferSchemaType<typeof panditContactSchema>;
export const PanditContactModel = model("PanditContact", panditContactSchema);
