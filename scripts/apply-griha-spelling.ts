
import mongoose from "mongoose";
import { config } from "dotenv";

config({ override: true });
const apply = process.argv.includes("--apply");

const SLUG_MOVES = [
  { col: "blogs", old: "grah-pravesh-pooja-in-greater-noida", next: "griha-pravesh-pooja-in-greater-noida", base: "/blog" },
  { col: "products", old: "grah-pravesh-samagri-kit", next: "griha-pravesh-samagri-kit", base: "/products" },
];
// Text collections where visible wording is corrected. (bookings and auditlogs are records — left alone.)
const TEXT_COLLECTIONS = ["blogs", "poojas", "products", "poojacategories", "productcategories", "samagritemplates", "festivals", "seopages", "pages", "homepagebanners", "faqs", "testimonials"];
// Fields whose values are URLs / file paths / slugs — never rewritten by the text rule.
const SKIP_KEYS = new Set(["slug", "images", "image", "featuredImage", "coverImage", "gallery", "url", "photo", "relatedPoojas", "relatedBlogSlugs", "relatedProductSlugs", "_id"]);
const SPELLING = /\bgrah([ -])pravesh/gi;

function fixCase(m: string) {
  // Grah Pravesh -> Griha Pravesh, GRAH -> GRIHA, grah -> griha
  return m.replace(/grah/i, (g) => (g === "GRAH" ? "GRIHA" : g[0] === "G" ? "Griha" : "griha"));
}

let totalChanges = 0;
function walk(v: unknown, key: string | null, path: string, out: { path: string; before: string }[]): unknown {
  if (typeof v === "string") {
    if (key && SKIP_KEYS.has(key)) return v;
    if (/^(https?:)?\/\//.test(v) || /^\/[\w./-]+$/.test(v)) return v; // links / paths
    if (!SPELLING.test(v)) { SPELLING.lastIndex = 0; return v; }
    SPELLING.lastIndex = 0;
    out.push({ path, before: v.slice(0, 70) });
    return v.replace(SPELLING, fixCase);
  }
  if (Array.isArray(v)) return v.map((x, i) => walk(x, key, `${path}[${i}]`, out));
  if (v && typeof v === "object" && !(v instanceof Date) && !(v instanceof mongoose.Types.ObjectId) && !("_bsontype" in (v as object))) {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) o[k] = walk(x, k, path ? `${path}.${k}` : k, out);
    return o;
  }
  return v;
}

// Old URLs inside stored links, and old slugs inside "related" lists.
function relink(v: unknown, key: string | null): [unknown, number] {
  if (typeof v === "string") {
    let s = v; let n = 0;
    for (const m of SLUG_MOVES) {
      // Page links only: not a file name like /products/<old>.jpg, not a longer slug.
      const link = new RegExp(`${m.base}/${m.old}(?![\\w-]|\\.[\\w])`, "g");
      if (link.test(s)) { s = s.replace(link, `${m.base}/${m.next}`); n++; }
      if (key && /^related(Blog|Product)Slugs$/.test(key) && s === m.old) { s = m.next; n++; }
    }
    return [s, n];
  }
  if (Array.isArray(v)) { let n = 0; const o = v.map((x) => { const [r, c] = relink(x, key); n += c; return r; }); return [o, n]; }
  if (v && typeof v === "object" && !(v instanceof Date) && !(v instanceof mongoose.Types.ObjectId) && !("_bsontype" in (v as object))) {
    let n = 0; const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) { const [r, c] = relink(x, k); o[k] = r; n += c; }
    return [o, n];
  }
  return [v, 0];
}

await mongoose.connect(process.env.MONGODB_URI!);
const db = mongoose.connection.db!;
const tag = apply ? "APPLY" : "DRY  ";

// 1. Slugs + redirects
for (const m of SLUG_MOVES) {
  const doc = await db.collection(m.col).findOne({ slug: m.old });
  const clash = await db.collection(m.col).findOne({ slug: m.next });
  if (!doc) console.log(`${tag} ${m.col}: ${m.old} not found (already renamed?)`);
  else if (clash) console.log(`SKIP  ${m.col}: ${m.next} already exists — resolve by hand`);
  else {
    console.log(`${tag} ${m.col}: slug ${m.old} -> ${m.next}`);
    if (apply) await db.collection(m.col).updateOne({ _id: doc._id }, { $set: { slug: m.next, updatedAt: new Date() } });
  }
  const from = `${m.base}/${m.old}`, to = `${m.base}/${m.next}`;
  const has = await db.collection("seoredirects").findOne({ fromPath: from });
  console.log(`${tag} redirect 301 ${from} -> ${to}${has ? " (exists)" : ""}`);
  if (apply && !has) await db.collection("seoredirects").insertOne({ fromPath: from, toPath: to, statusCode: 301, isActive: true, note: "Griha Pravesh spelling", createdAt: new Date(), updatedAt: new Date() });
}

// 2. Stored links + related lists
for (const col of TEXT_COLLECTIONS.concat(["seofootergroups"])) {
  for (const d of await db.collection(col).find({}).toArray()) {
    const [next, n] = relink(d, null);
    if (!n) continue;
    console.log(`${tag} ${col} ${String(d._id).slice(-5)} (${d.slug ?? d.name ?? d.title ?? ""}): ${n} link(s) updated`);
    totalChanges += n;
    if (apply) { const { _id, ...rest } = next as Record<string, unknown>; void _id; await db.collection(col).replaceOne({ _id: d._id }, rest); }
  }
}

// 3. Wording
for (const col of TEXT_COLLECTIONS) {
  for (const d of await db.collection(col).find({}).toArray()) {
    const out: { path: string; before: string }[] = [];
    const next = walk(d, null, "", out) as Record<string, unknown>;
    if (!out.length) continue;
    console.log(`${tag} ${col} ${String(d._id).slice(-5)} (${d.slug ?? d.name ?? ""}): ${out.length} text field(s): ${out.slice(0, 4).map((o) => o.path).join(", ")}`);
    totalChanges += out.length;
    if (apply) { const { _id, ...rest } = next; void _id; await db.collection(col).replaceOne({ _id: d._id }, rest); }
  }
}
console.log(`\n${tag} done — ${totalChanges} wording/link change(s)${apply ? "" : ". Re-run with --apply to write."}`);
await mongoose.disconnect();
