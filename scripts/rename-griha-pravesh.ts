// SEO audit task 22: /poojas/grah-pravesh-puja -> /poojas/griha-pravesh-puja
// Renames the slug, updates stored links and adds a permanent 301 redirect
// (served by the site's redirect middleware) in one step.
//   npx tsx scripts/rename-griha-pravesh.ts           # dry run
//   npx tsx scripts/rename-griha-pravesh.ts --apply   # write
import mongoose from "mongoose";
import { config } from "dotenv";

config({ override: true });
const apply = process.argv.includes("--apply");
const OLD = "grah-pravesh-puja";
const NEW = "griha-pravesh-puja";

function replaceDeep(v: unknown): [unknown, number] {
  if (typeof v === "string") return v.includes(`/poojas/${OLD}`) ? [v.split(`/poojas/${OLD}`).join(`/poojas/${NEW}`), 1] : [v, 0];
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
const pooja = await db.collection("poojas").findOne({ slug: OLD });
if (!pooja) console.log(`pooja ${OLD} not found (already renamed?)`);
else {
  console.log(`${apply ? "APPLY" : "DRY  "} poojas: slug ${OLD} -> ${NEW}`);
  if (apply) await db.collection("poojas").updateOne({ _id: pooja._id }, { $set: { slug: NEW, updatedAt: new Date() } });
}
// Other poojas/festivals listing it as related
for (const col of ["poojas", "festivals"]) {
  const n = await db.collection(col).countDocuments({ relatedPoojas: OLD });
  if (n) console.log(`${apply ? "APPLY" : "DRY  "} ${col}.relatedPoojas: ${n}`);
  if (n && apply) await db.collection(col).updateMany({ relatedPoojas: OLD }, { $set: { "relatedPoojas.$[s]": NEW } }, { arrayFilters: [{ s: OLD }] });
}
// Stored links (footer groups, SEO pages, blogs, homepage banner)
for (const col of ["seofootergroups", "seopages", "blogs", "homepagebanners", "pages"]) {
  for (const doc of await db.collection(col).find({}).toArray()) {
    const [next, n] = replaceDeep(doc);
    if (!n) continue;
    console.log(`${apply ? "APPLY" : "DRY  "} ${col} ${doc._id}: ${n} link(s)`);
    if (apply) { const { _id, ...rest } = next as Record<string, unknown>; void _id; await db.collection(col).replaceOne({ _id: doc._id }, { ...rest, _id: doc._id }); }
  }
}
console.log(`${apply ? "APPLY" : "DRY  "} 301 /poojas/${OLD} -> /poojas/${NEW}`);
if (apply) {
  await db.collection("seoredirects").updateOne(
    { fromPath: `/poojas/${OLD}` },
    { $set: { toPath: `/poojas/${NEW}`, statusCode: 301, isActive: true, updatedAt: new Date() }, $setOnInsert: { createdAt: new Date() } },
    { upsert: true },
  );
}
await mongoose.disconnect();
