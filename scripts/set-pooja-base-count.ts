
import mongoose from "mongoose";
import { config } from "dotenv";

config({ override: true });
const apply = process.argv.includes("--apply");
const TARGET = 700;
const PERFORMED = ["payment_received", "booking_confirmed", "pandit_assignment_pending", "pandit_assigned", "pandit_accepted", "pandit_on_the_way", "pooja_started", "pooja_completed", "closed", "rescheduled"];

await mongoose.connect(process.env.MONGODB_URI!);
const db = mongoose.connection.db!;
// Same rule as the public /stats: a pandit is assigned and the puja date has passed.
const counted = await db.collection("bookings").countDocuments({
  pandit: { $ne: null },
  $or: [{ status: { $in: ["pooja_completed", "closed"] } }, { status: { $in: PERFORMED }, poojaDate: { $lt: new Date() } }],
});
const settings = await db.collection("settings").findOne({});
if (!settings) throw new Error("settings document not found");
const current = settings.statsOffsets?.poojas ?? 0;
const base = Math.max(0, TARGET - counted);
console.log(`counted from bookings: ${counted} | current base: ${current} | new base: ${base} -> homepage shows ${counted + base}+`);
if (current === base) console.log("already set — nothing to do");
else {
  console.log(`${apply ? "APPLY" : "DRY  "} statsOffsets.poojas ${current} -> ${base}`);
  if (apply) await db.collection("settings").updateOne({ _id: settings._id }, { $set: { "statsOffsets.poojas": base } });
}
await mongoose.disconnect();
