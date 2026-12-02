// Owner-approved (2 Dec): "Sindoor for Hanuman Ji Chola" sells at ₹25 (it was ₹5).
//   npx tsx scripts/set-sindoor-price.ts           # dry run (default)
//   npx tsx scripts/set-sindoor-price.ts --apply   # write
// Selling and market price are kept equal so no strike-through "discount" appears.
import mongoose from "mongoose";
import { config } from "dotenv";

config({ override: true });
const apply = process.argv.includes("--apply");
const SLUG = "sindoor-hanuman-ji-chola";
const PRICE = 25;

await mongoose.connect(process.env.MONGODB_URI!);
const col = mongoose.connection.db!.collection("products");
const p = await col.findOne({ slug: SLUG });
if (!p) console.log(`${SLUG} not found`);
else if (p.sellingPrice === PRICE && p.marketPrice === PRICE) console.log(`${SLUG} already ₹${PRICE} — nothing to do`);
else {
  console.log(`${apply ? "APPLY" : "DRY  "} ${p.name}: sellingPrice ₹${p.sellingPrice} -> ₹${PRICE}, marketPrice ₹${p.marketPrice} -> ₹${PRICE}`);
  if (apply) await col.updateOne({ _id: p._id }, { $set: { sellingPrice: PRICE, marketPrice: PRICE, updatedAt: new Date() } });
}
await mongoose.disconnect();
