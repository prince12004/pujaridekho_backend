// Audit task 8: write the brand as "PujariDekho" in stored content
// (blogs, products, pujas, festivals, SEO/CMS pages). Testimonials are not
// touched — those are customers' own words.
//   npx tsx scripts/fix-brand-name.ts           # dry run
//   npx tsx scripts/fix-brand-name.ts --apply   # write
import mongoose from "mongoose";
import { config } from "dotenv";

config({ override: true });
const apply = process.argv.includes("--apply");
const RX = /Pujari Dekho/g;

function replaceDeep(v: unknown): [unknown, number] {
  if (typeof v === "string") { const n = (v.match(RX) ?? []).length; return n ? [v.replace(RX, "PujariDekho"), n] : [v, 0]; }
  if (Array.isArray(v)) { let n = 0; const out = v.map((x) => { const [r, c] = replaceDeep(x); n += c; return r; }); return [out, n]; }
  if (v && typeof v === "object" && !(v instanceof Date) && !(v instanceof mongoose.Types.ObjectId)) {
    let n = 0; const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) { const [r, c] = replaceDeep(x); out[k] = r; n += c; }
    return [out, n];
  }
  return [v, 0];
}

await mongoose.connect(process.env.MONGODB_URI!);
const db = mongoose.connection.db!;
let total = 0;
for (const col of ["blogs", "products", "poojas", "festivals", "seopages", "seofootergroups", "pages", "homepagebanners", "productcategories", "poojacategories"]) {
  for (const doc of await db.collection(col).find({}).toArray()) {
    const [next, n] = replaceDeep(doc);
    if (!n) continue;
    total += n;
    console.log(`${apply ? "APPLY" : "DRY  "} ${col} ${(doc as { slug?: string }).slug ?? doc._id}: ${n}`);
    if (apply) { const { _id, ...rest } = next as Record<string, unknown>; void _id; await db.collection(col).replaceOne({ _id: doc._id }, { ...rest, _id: doc._id }); }
  }
}
console.log(`${apply ? "APPLY" : "DRY  "} total replacements: ${total}`);
await mongoose.disconnect();
