import { Schema, model, type InferSchemaType } from "mongoose";

const socialLinksSchema = new Schema(
  {
    facebook: { type: String, default: "" },
    instagram: { type: String, default: "" },
    youtube: { type: String, default: "" },
    twitter: { type: String, default: "" },
  },
  { _id: false },
);

// Mobile app version gate, read by the Flutter app on launch:
//   installed < minVersion    → blocking "Update required"
//   installed < latestVersion → dismissible "Update available"
const appPlatformSchema = new Schema(
  {
    minVersion: { type: String, default: "1.0.0" },
    latestVersion: { type: String, default: "1.0.0" },
    storeUrl: { type: String, default: "" },
  },
  { _id: false },
);

const appSettingsSchema = new Schema(
  {
    android: { type: appPlatformSchema, default: () => ({}) },
    ios: { type: appPlatformSchema, default: () => ({}) },
    updateMessage: { type: String, default: "A new version of PujariDekho is available." },
  },
  { _id: false },
);

// The "download the app" promotion shown on the website.
const appPromoSchema = new Schema(
  {
    enabled: { type: Boolean, default: true },
    title: { type: String, default: "Get 20% OFF!" },
    description: { type: String, default: "Book your first Puja through the PujariDekho App and enjoy an exclusive 20% discount." },
    imageUrl: { type: String, default: "" },
    googlePlayText: { type: String, default: "Download on Google Play" },
    appStoreText: { type: String, default: "Download on App Store" },
    // home, poojas, pooja_detail, checkout, footer, popup
    locations: { type: [String], default: () => ["home", "poojas", "pooja_detail", "checkout", "footer", "popup"] },
    startDate: { type: Date },
    endDate: { type: Date },
    // e.g. "pujaridekho://" — turns on "Open in app". Needs the app to register the scheme.
    deepLinkScheme: { type: String, default: "" },
    // Change this to show the pop-up again to people who already closed it.
    campaignId: { type: String, default: "1" },
  },
  { _id: false },
);

const settingsSchema = new Schema(
  {
    siteName: { type: String, default: "PujariDekho" },
    tagline: { type: String, default: "Aapki Har Puja Ke Pujari" },
    contactPhone: { type: String, default: "" },
    contactWhatsapp: { type: String, default: "" },
    contactEmail: { type: String, default: "" },
    officeAddress: { type: String, default: "" },
    officeHours: { type: String, default: "" },
    socialLinks: { type: socialLinksSchema, default: () => ({}) },
    maintenanceMode: { type: Boolean, default: false },
    maintenanceMessage: { type: String, default: "" },
    // Defaults apply even to the existing settings document, so GET /settings
    // never returns a null "app" object.
    app: { type: appSettingsSchema, default: () => ({}) },
    appPromo: { type: appPromoSchema, default: () => ({}) },
    // Added on top of the live database counts shown on the homepage / About
    // page. Only use a number you can evidence (e.g. documented offline pujas) —
    // these figures appear in ads and must survive a "show me" request.
    statsOffsets: {
      type: new Schema(
        {
          verifiedPandits: { type: Number, default: 0, min: 0 },
          poojas: { type: Number, default: 0, min: 0 },
          families: { type: Number, default: 0, min: 0 },
        },
        { _id: false },
      ),
      default: () => ({}),
    },
  },
  { timestamps: true },
);

export type SettingsDocument = InferSchemaType<typeof settingsSchema>;
export const SettingsModel = model("Settings", settingsSchema);
