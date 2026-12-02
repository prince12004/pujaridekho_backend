// Pending-issues #3: replace the stock (Unsplash) photos still stored on categories, blog posts, a puja and
// the festival pages with our own photos (the hero photo and photos of the samagri we sell).
//   npx tsx scripts/replace-unsplash-images.ts           # dry run (default) — prints every change
//   npx tsx scripts/replace-unsplash-images.ts --apply   # write
// Safe to run twice (only touches values that still contain "unsplash.com"). Audit-log history is left alone.
import mongoose from "mongoose";
import { config } from "dotenv";

config({ override: true });
const apply = process.argv.includes("--apply");
const SITE = "https://pujaridekho.com";
const P = (f: string) => `${SITE}/products/${f}`;
const S = (f: string) => `${SITE}/samagri/${f}`;
const HERO = `${SITE}/hero/puja-setup-1080.webp`;

const BY_SLUG: Record<string, Record<string, string>> = {
  productcategories: {
    "pooja-samagri-kits": P("satyanarayan-katha-samagri-kit.jpg"),
    rudraksha: P("rudraksha-mala-108.jpg"),
    "idols-murtis": HERO,
    yantra: P("navgrah-shanti-samagri-kit.jpg"),
    "brass-copper-items": S("copper-kalash.jpg"),
    "incense-dhoop": S("dhoop.jpg"),
    "hawan-samagri": P("complete-hawan-samagri-kit.jpg"),
    "spiritual-accessories": P("rudraksha-single-bead.jpg"),
    books: S("hanuman-chalisa-book-bhajan-kit.jpg"),
  },
  poojacategories: {
    "griha-vastu-puja": P("grah-pravesh-samagri-kit.jpg"),
    "dev-puja": P("satyanarayan-katha-samagri-kit.jpg"),
    "shanti-havan-puja": P("complete-hawan-samagri-kit.jpg"),
    "sanskar-puja": P("birthday-pooja-samagri-kit.jpg"),
    "path-anushthan": P("sundarkand-path-samagri-kit.jpg"),
  },
  blogs: {
    "griha-pravesh-2026-vidhi-guide": P("grah-pravesh-samagri-kit.jpg"),
    "navgraha-shanti-when-you-need-it": P("navgrah-shanti-samagri-kit.jpg"),
    "sawan-somwar-2026-fasting-rules": P("rudrabhishek-samagri-kit.jpg"),
    "satyanarayan-puja-vidhi-and-benefits": P("satyanarayan-katha-samagri-kit.jpg"),
    "kaal-sarp-dosh-myths-and-facts": P("navgrah-samidha-pack.jpg"),
    "rudraksha-guide-mukhi-and-meaning": P("rudraksha-mala-108.jpg"),
    "mundan-ceremony-right-age-and-vidhi": P("birthday-pooja-samagri-kit.jpg"),
    "vastu-tips-for-main-entrance": P("grah-pravesh-samagri-kit.jpg"),
    "diwali-2026-lakshmi-puja-muhurat": HERO,
    "importance-of-ganesh-puja-at-home": S("ganesh-visarjan-kit-eco-friendly.jpg"),
    "ganesh-chaturthi-puja-2025": S("ganesh-visarjan-kit-eco-friendly.jpg"),
  },
  poojas: { "ganesh-sthapana-visarjan": S("ganesh-visarjan-kit-eco-friendly.jpg") },
};
const IMAGE_FIELDS: Record<string, string[]> = {
  productcategories: ["image"],
  poojacategories: ["image"],
  blogs: ["coverImage"],
  poojas: ["featuredImage"],
};

await mongoose.connect(process.env.MONGODB_URI!);
const db = mongoose.connection.db!;
const tag = apply ? "APPLY" : "DRY  ";
let changes = 0;
const unmapped: string[] = [];

for (const [col, map] of Object.entries(BY_SLUG)) {
  for (const d of await db.collection(col).find({}).toArray()) {
    for (const field of IMAGE_FIELDS[col]) {
      const cur = d[field];
      if (typeof cur !== "string" || !cur.includes("unsplash.com")) continue;
      const next = map[d.slug];
      if (!next) { unmapped.push(`${col}/${d.slug}`); continue; }
      console.log(`${tag} ${col}/${d.slug}.${field} -> ${next.replace(SITE, "")}`);
      changes++;
      if (apply) await db.collection(col).updateOne({ _id: d._id }, { $set: { [field]: next } });
    }
  }
}

// Festival pages: every stock URL (cover + gallery) becomes our hero photo.
for (const d of await db.collection("festivals").find({}).toArray()) {
  let n = 0;
  const swap = (v: unknown): unknown => (typeof v === "string" && v.includes("unsplash.com") ? (n++, HERO) : v);
  const set: Record<string, unknown> = {};
  if (d.featuredImage) { const v = swap(d.featuredImage); if (v !== d.featuredImage) set.featuredImage = v; }
  if (Array.isArray(d.gallery)) { const g = d.gallery.map(swap); if (n && g.length) set.gallery = Array.from(new Set(g)); }
  if (!Object.keys(set).length) continue;
  console.log(`${tag} festivals/${d.slug}: ${Object.keys(set).join(", ")} (${n} stock URL(s))`);
  changes++;
  if (apply) await db.collection("festivals").updateOne({ _id: d._id }, { $set: set });
}

if (unmapped.length) console.log(`\nNO MAPPING for: ${unmapped.join(", ")} (left as is)`);
console.log(`\n${tag} done — ${changes} record(s)${apply ? "" : ". Re-run with --apply to write."}`);
await mongoose.disconnect();
