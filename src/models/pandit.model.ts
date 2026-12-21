import { Schema, model, type InferSchemaType } from "mongoose";

const bankDetailsSchema = new Schema(
  {
    accountHolderName: String,
    accountNumber: String,
    ifsc: String,
  },
  { _id: false },
);

export const PANDIT_VERIFICATION_STATUSES = [
  "application_pending",
  "documents_pending",
  "under_verification",
  "verified",
  "rejected",
  "suspended",
  "inactive",
] as const;

const panditSchema = new Schema(
  {
    photo: { type: String },
    fullName: { type: String, required: true, trim: true },
    mobile: { type: String, required: true, trim: true, index: true },
    alternateMobile: { type: String },
    email: { type: String, lowercase: true, trim: true },
    dob: { type: Date },
    gender: { type: String, enum: ["male", "female", "other"] },
    experienceYears: { type: Number, min: 0, default: 0 },
    bio: { type: String },
    languages: { type: [String], default: [] },
    qualifications: { type: [String], default: [] },
    specializations: { type: [String], default: [] },
    cities: { type: [String], default: [] },
    serviceAreas: { type: [String], default: [] },
    address: { type: String },
    idProofUrl: { type: String },
    certificates: { type: [String], default: [] },
    bankDetails: { type: bankDetailsSchema, default: {} },
    upiId: { type: String },
    commissionPercent: { type: Number, min: 0, max: 100, default: 0 },
    availabilityNotes: { type: String },
    verificationStatus: {
      type: String,
      enum: PANDIT_VERIFICATION_STATUSES,
      default: "application_pending",
    },
    accountStatus: { type: String, enum: ["active", "inactive"], default: "active" },
    featured: { type: Boolean, default: false },
    // Developer/test pandit: works in the app but is hidden from the public website, sitemap and public counts.
    isTest: { type: Boolean, default: false },
    // Public listing order set in Admin → Pandits (1 = first). Empty = after all ranked pandits.
    displayOrder: { type: Number, default: null, min: 1 },
    adminNotes: { type: String },
    rating: { type: Number, default: 0, min: 0, max: 5 },
    completedPoojas: { type: Number, default: 0 },

    // Pandit mobile app (pujaripandit_app) login — set by admin (or via the
    // self-service forgot-password OTP flow) once a pandit is verified.
    // select: false — never returned by a default find(); the auth service
    // explicitly .select("+passwordHash") when checking it.
    passwordHash: { type: String, select: false, default: null },
    // Pandit-controlled toggle (mobile app home/profile screen) — whether
    // they're currently accepting new assignments. Independent of
    // accountStatus (admin-controlled, active/inactive).
    isAvailable: { type: Boolean, default: true },
    // Pandit app login throttling: after 5 wrong passwords the account is
    // locked for 15 minutes (counter resets on a successful login).
    loginFailedCount: { type: Number, default: 0, select: false },
    loginLockedUntil: { type: Date, default: null, select: false },
  },
  { timestamps: true },
);

panditSchema.index({ cities: 1, verificationStatus: 1 });

export type PanditDocument = InferSchemaType<typeof panditSchema>;
export const PanditModel = model("Pandit", panditSchema);
