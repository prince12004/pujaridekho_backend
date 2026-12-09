// Adds the APP20 coupon and the new puja names. Prints what it would do unless run with --apply.
//   npx tsx scripts/seed-app-offer-and-pujas.ts            (dry run)
//   npx tsx scripts/seed-app-offer-and-pujas.ts --apply
//
// New pujas are created as DRAFT with a price of 0 and no description: the
// price, content and images must be entered in Admin → All Pujas, then
// published. Nothing here invents a price or any wording.
import mongoose from "mongoose";
import { config } from "dotenv";
import { CouponModel } from "../src/models/coupon.model.js";
import { PoojaModel } from "../src/models/pooja.model.js";
import { PoojaCategoryModel } from "../src/models/pooja-category.model.js";
import { FestivalModel } from "../src/models/festival.model.js";

config({ override: true });
const apply = process.argv.includes("--apply");

// Each puja goes under the closest EXISTING category (so no duplicate categories appear).
const SANSKAR = "Sanskar Pujas", GRIHA = "Griha & Vastu Pujas", DEV = "Dev Pujas", SHANTI = "Shanti & Havan Pujas", PATH = "Path & Anushthan", FESTIVAL = "Festival Pujas";
const NEW_PUJAS: [string, string][] = [
  ["Marriage Puja", SANSKAR], ["Vivah Puja", SANSKAR], ["Vivah Sanskar", SANSKAR], ["Engagement Puja", SANSKAR], ["Anniversary Puja", SANSKAR], ["Gauri Shankar Puja", DEV],
  ["Griha Pravesh Puja", GRIHA], ["Vastu Shanti Puja", GRIHA], ["Bhoomi Pujan", GRIHA], ["Office Opening Puja", GRIHA], ["Shop Opening Puja", GRIHA], ["House Warming Puja", GRIHA],
  ["Satyanarayan Katha", PATH], ["Ganesh Puja", DEV], ["Lakshmi Puja", DEV], ["Rudrabhishek Puja", DEV], ["Navgraha Shanti Puja", SHANTI], ["Maha Mrityunjaya Jaap", PATH],
  ["Sundarkand Path", PATH], ["Durga Puja", DEV], ["Shiv Puja", DEV], ["Hanuman Puja", DEV],
  ["Diwali Puja", FESTIVAL], ["Navratri Puja", FESTIVAL], ["Karwa Chauth Puja", FESTIVAL], ["Holi Puja", FESTIVAL], ["Raksha Bandhan Puja", FESTIVAL], ["Janmashtami Puja", FESTIVAL], ["Ganesh Chaturthi Puja", FESTIVAL], ["Dhanteras Puja", FESTIVAL],
];

const slugify = (s: string) => s.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
// "Griha Pravesh Puja" and "Grah Pravesh Pooja" are the same service.
const key = (s: string) =>
  s.toLowerCase().replace(/\bgrah\b/g, "griha").replace(/\b(puja|pooja|poojan|pujan|katha|path|jaap)\b/g, "").replace(/[^a-z]+/g, " ").trim();

async function main() {
  await mongoose.connect(process.env.MONGODB_URI!);
  console.log(apply ? "APPLYING changes\n" : "DRY RUN: nothing is written (add --apply)\n");

  const [poojas, festivals, categories] = await Promise.all([PoojaModel.find({}, "name slug status").lean(), FestivalModel.find({}, "name slug").lean(), PoojaCategoryModel.find({}, "name slug").lean()]);
  const taken = new Map<string, string>();
  for (const p of poojas) taken.set(key(p.name), `puja "${p.name}" (${p.status})`);
  for (const f of festivals) taken.set(key(f.name), `festival "${f.name}"`);
  const slugs = new Set(poojas.map((p) => p.slug));

  let created = 0;
  for (const [name, categoryName] of NEW_PUJAS) {
    const category = categories.find((c) => c.name === categoryName);
    const have = taken.get(key(name));
    if (have) { console.log(`  skip  ${name}  (already have ${have})`); continue; }
    if (!category) { console.log(`  skip  ${name}  (category "${categoryName}" not found)`); continue; }
    let slug = slugify(name);
    while (slugs.has(slug)) slug += "-2";
    console.log(`  ADD   ${name}  → /${slug}  in "${categoryName}"  (draft, price 0)`);
    if (apply) await PoojaModel.create({ name, slug, startingPrice: 0, status: "draft", category: category._id });
    slugs.add(slug);
    taken.set(key(name), name);
    created++;
  }

  // Any coupon already marked as the app offer (or an existing APP20) is left alone: there must be only one.
  const existing = await CouponModel.findOne({ $or: [{ code: "APP20" }, { isAppOffer: true }] });
  console.log(`\nAPP20 coupon: ${existing ? `not created, "${existing.code}" already exists` : "will be created (20% off, app only, first booking, once per customer)"}`);
  if (!existing && apply) {
    await CouponModel.create({
      code: "APP20",
      description: "20% off your first booking in the PujariDekho app",
      type: "percentage",
      value: 20,
      component: "total",
      platforms: ["android_app", "ios_app"],
      firstBookingOnly: true,
      perUserLimit: 1,
      applicableTo: "poojas",
      status: "active",
      isAppOffer: true,
    });
  }
  console.log(`\n${created} new puja(s) ${apply ? "created" : "would be created"}.`);
  await mongoose.disconnect();
}
main().catch((e) => { console.error(e); process.exit(1); });
