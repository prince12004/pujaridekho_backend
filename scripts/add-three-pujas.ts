/**
 * Adds three pujas with full content, packages and a samagri list:
 *   Maha Mrityunjaya Jaap, Vivah Sanskar, Engagement Puja.
 *
 * - Dry run by default (prints what would be written). `--apply` writes. `--publish` (with --apply) makes them live;
 *   without it they are saved as drafts.
 * - Samagri items and their prices are copied from items ALREADY in the live samagri templates (by name), so no new
 *   price is invented. Anything not in that catalogue is listed as "customer arranges" with no price.
 * - Safe to re-run: a puja whose slug already exists is skipped.
 */
import "dotenv/config";
import mongoose from "mongoose";
import { PoojaModel } from "../src/models/pooja.model.js";
import { PoojaCategoryModel } from "../src/models/pooja-category.model.js";
import { SamagriTemplateModel } from "../src/models/samagri-template.model.js";

const APPLY = process.argv.includes("--apply");
const PUBLISH = process.argv.includes("--publish");

interface Spec {
  name: string;
  slug: string;
  category: string;
  duration: string;
  startingPrice: number;
  marketPrice: number;
  shortDescription: string;
  fullDescription: string;
  importance: string;
  whoShouldPerform: string;
  benefits: string[];
  vidhi: [string, string][];
  faq: [string, string][];
  packages: { name: string; price: number; duration: string; panditCount: number }[];
  /** Existing catalogue item name → required (true) or optional add-on (false). */
  samagri: [string, boolean][];
  customerArranges: string[];
  seoTitle: string;
}

const BASIC: [string, boolean][] = [
  ["Roli", true], ["Kumkum", true], ["Haldi", true], ["Chandan", true], ["Akshat", true], ["Kalawa", true], ["Gangajal", true],
  ["Kalash", true], ["Supari", true], ["Kapoor", true], ["Agarbatti", true], ["Dhoop", true], ["Cotton Batti", true], ["Deepak", true],
  ["Match Box", true], ["Mishri", true],
];
const HAVAN_ADDONS: [string, boolean][] = [
  ["Havan Kund", false], ["Havan Samagri Mix", false], ["Samidha", false], ["Mango Wood", false], ["Guggul", false], ["Til", false], ["Dona", false], ["Gari Gola/Dry Coconut", false],
];

const SPECS: Spec[] = [
  {
    name: "Maha Mrityunjaya Jaap",
    slug: "maha-mrityunjaya-jaap",
    category: "Path & Anushthan",
    duration: "2-3 Hours",
    startingPrice: 3100,
    marketPrice: 4100,
    shortDescription: "Chanting of the Maha Mrityunjaya Mantra of Lord Shiva by a verified pandit at your home, with an optional havan.",
    fullDescription:
      "The Maha Mrityunjaya Mantra is among the most revered mantras dedicated to Lord Shiva, found in the Rigveda and chanted for protection, good health and peace of mind. In this jaap, the pandit takes a sankalp in your family's name and recites the mantra with devotion, counting the chants on a mala. You can choose the jaap alone, or add a havan with a second pandit. The pandit explains each step so the family can take part. The number of chants and the timing are agreed with the pandit before the puja, according to your wish and the time you have.",
    importance:
      "The Maha Mrityunjaya Mantra (\"Om Tryambakam Yajamahe Sugandhim Pushtivardhanam…\") is traditionally recited to seek Lord Shiva's protection, especially during illness, before surgery, on birthdays, on Mondays and during Shravan. Many families also have it chanted in gratitude and for the well-being of elders.",
    whoShouldPerform:
      "Families seeking peace of mind and Lord Shiva's blessings for the health and long life of a loved one, or those wishing to have the jaap done on a birthday, during Shravan, on Mondays or Maha Shivratri.",
    benefits: [
      "A traditional prayer to Lord Shiva for protection and well-being of the family",
      "Performed by a verified pandit with sankalp taken in your family's name",
      "Optional havan to complete the jaap in the traditional way",
      "The pandit explains the mantra and each step of the ritual",
    ],
    vidhi: [
      ["Sankalp", "The pandit takes a sankalp (vow) naming the family and the purpose for which the jaap is performed."],
      ["Ganesh Puja", "Lord Ganesh is worshipped first so that the puja goes ahead without obstacles."],
      ["Kalash Sthapana", "A kalash filled with Gangajal is established and worshipped."],
      ["Shiv Puja", "Lord Shiva is worshipped with roli, akshat, flowers, bel patra, dhoop and deep."],
      ["Maha Mrityunjaya Jaap", "The mantra is chanted on a mala, in the agreed number of rounds."],
      ["Havan (optional)", "In the havan package, ahutis are offered into the sacred fire along with the mantra."],
      ["Aarti and Prasad", "The puja ends with Shiv aarti, shanti path and distribution of prasad."],
    ],
    faq: [
      ["How long does the Maha Mrityunjaya Jaap take?", "The jaap with one pandit usually takes 2-3 hours. With havan and a second pandit it takes about 3-4 hours. The exact time depends on the number of chants you choose."],
      ["How many times is the mantra chanted?", "The number of chants is decided with the pandit before the puja, based on your sankalp and the time available. Please tell us your preference while booking."],
      ["Is samagri included in the price?", "The package price is the pandit's fee. You can add PujariDekho's samagri kit during booking, or arrange the items yourself."],
      ["Can the jaap be done for someone who is not at home?", "Yes. The sankalp can be taken in the name of any family member, even if they are in another city or in hospital."],
    ],
    packages: [
      { name: "Maha Mrityunjaya Jaap (1 Pandit)", price: 3100, duration: "2-3 Hours", panditCount: 1 },
      { name: "Maha Mrityunjaya Jaap with Havan (2 Pandits)", price: 6100, duration: "3-4 Hours", panditCount: 2 },
    ],
    samagri: [
      ...BASIC, ["Janeu", true], ["Shiv Vastra", true], ["Honey", true], ["Coconut", true], ["Mango Leaves (Toran)", true], ["Brass Plate", true],
      ["Rudraksha mala", false], ["Bhang", false], ["Peela Cloth", false], ["Panchmewa", false], ...HAVAN_ADDONS,
    ],
    customerArranges: ["Fruits", "Milk", "Curd", "Fresh Flowers"],
    seoTitle: "Maha Mrityunjaya Jaap — Book Online | PujariDekho",
  },
  {
    name: "Vivah Sanskar",
    slug: "vivah-sanskar",
    category: "Sanskar Pujas",
    duration: "3-4 Hours",
    startingPrice: 5100,
    marketPrice: 7100,
    shortDescription: "The complete Hindu wedding ceremony conducted by experienced pandits, with all rituals explained to the families.",
    fullDescription:
      "Vivah Sanskar is the sacred Hindu wedding ceremony in which the bride and groom take vows before the sacred fire. Our pandits conduct the full vidhi in Sanskrit with simple explanations in Hindi, so both families understand and enjoy each step. The ceremony includes Ganesh puja, kanyadaan, havan, the pheras and the saptapadi. The pandit coordinates with the family beforehand on the muhurat and the rituals customary in your community, so the ceremony follows your family's tradition.",
    importance:
      "Vivah is one of the sixteen sanskars in Hindu tradition. The fire is the witness of the vows, and the saptapadi (seven steps) is the heart of the ceremony. Customs differ across families and regions, so the pandit follows the ones your family tells him to.",
    whoShouldPerform:
      "Couples and families who want a traditional Vedic wedding ceremony at home, a banquet hall or a temple, conducted by a pandit who explains the rituals.",
    benefits: [
      "The complete wedding vidhi conducted in the traditional way",
      "Pandit coordinates the muhurat and family customs beforehand",
      "Mantras explained in simple Hindi for both families",
      "Option of one or two pandits for larger ceremonies",
    ],
    vidhi: [
      ["Ganesh Puja and Sankalp", "The ceremony begins with Ganesh puja and a sankalp by both families."],
      ["Var Puja and Aagman", "The groom is welcomed and worshipped by the bride's family."],
      ["Kanyadaan", "The bride's parents give their daughter's hand to the groom with mantras."],
      ["Vivah Havan", "The sacred fire is lit and ahutis are offered with mantras."],
      ["Pheras", "The couple walks around the sacred fire, in the order followed by the family."],
      ["Saptapadi", "The couple takes seven steps together, each with a vow."],
      ["Sindoor and Mangalsutra", "The groom applies sindoor and the mangalsutra is worn, as the family custom requires."],
      ["Aashirwad", "The elders bless the couple and the ceremony ends with aarti."],
    ],
    faq: [
      ["How long does the Vivah ceremony take?", "The main ceremony usually takes 3-4 hours, depending on the customs your family follows."],
      ["Can the pandit follow our family's customs?", "Yes. Please share the customs of your community while booking so the pandit can prepare."],
      ["Does the price include the muhurat?", "The pandit helps you with the muhurat as part of the booking. The package price covers the pandit's fee for the ceremony."],
      ["Is samagri included in the price?", "No. The package price is the pandit's fee. You can add PujariDekho's samagri kit during booking and arrange items like fruits and flowers yourself."],
    ],
    packages: [
      { name: "Vivah Sanskar (1 Pandit)", price: 5100, duration: "3-4 Hours", panditCount: 1 },
      { name: "Vivah Sanskar (2 Pandits)", price: 11000, duration: "3-4 Hours", panditCount: 2 },
    ],
    samagri: [
      ...BASIC, ["Janeu", true], ["White Cloth", true], ["Honey", true], ["Coconut", true], ["Mango Leaves (Toran)", true], ["Brass Plate", true], ["Itr (Attar)", true],
      ["Peela Cloth", false], ["Lal Cloth", false], ["Panchmewa", false], ["Additional Ritual Essentials", false], ...HAVAN_ADDONS,
    ],
    customerArranges: ["Fruits", "Mithai", "Fresh Flowers", "Flower Mala", "Paan", "Milk", "Curd", "Ghee"],
    seoTitle: "Vivah Sanskar — Book a Pandit for Wedding | PujariDekho",
  },
  {
    name: "Engagement Puja",
    slug: "engagement-puja",
    category: "Sanskar Pujas",
    duration: "1-2 Hours",
    startingPrice: 2100,
    marketPrice: 3100,
    shortDescription: "A traditional engagement (sagai) puja by a verified pandit, to bless the couple before the wedding.",
    fullDescription:
      "The engagement puja, also called sagai or mangni, formally announces the couple's commitment before both families. The pandit performs Ganesh puja, takes the sankalp for both families, and guides the exchange of rings and tilak in the traditional way. It is a short, joyful ceremony that can be held at home or at a venue. Our pandit explains the ritual so that everyone present can take part.",
    importance:
      "The engagement is the first formal step towards a Hindu wedding. With the blessings of Lord Ganesh and the elders, the two families pledge to go ahead with the marriage. Customs such as tilak, ring exchange and gifts vary between communities, and the pandit follows your family's way.",
    whoShouldPerform:
      "Families who want a traditional engagement ceremony before the wedding, at home or at a hall, with a pandit to lead the rituals.",
    benefits: [
      "A traditional ceremony to bless the couple before the wedding",
      "Sankalp taken for both families together",
      "Guidance for tilak and ring exchange as per your custom",
      "A short ceremony that fits easily into the day",
    ],
    vidhi: [
      ["Ganesh Puja", "Lord Ganesh is worshipped to bless the occasion and remove obstacles."],
      ["Kalash Sthapana", "A kalash is established as a symbol of auspiciousness."],
      ["Sankalp", "The pandit takes a sankalp naming both families and the couple."],
      ["Tilak and Aashirwad", "Tilak is applied, and the elders bless the couple."],
      ["Ring Exchange", "The couple exchanges rings after the pandit's mantras."],
      ["Aarti and Prasad", "The ceremony ends with aarti and distribution of prasad."],
    ],
    faq: [
      ["How long does the Engagement Puja take?", "About 1-2 hours, depending on the customs followed."],
      ["Can the puja be done at a banquet hall?", "Yes. The pandit can come to your home or to a hall in the cities we serve. Please give the address while booking."],
      ["Is samagri included in the price?", "No. The package price is the pandit's fee. You can add PujariDekho's samagri kit during booking and arrange items such as fruits, flowers and sweets yourself."],
      ["Does the pandit bring the rings?", "No. The rings and gifts are arranged by the families. The pandit conducts the ritual around them."],
    ],
    packages: [
      { name: "Engagement Puja (1 Pandit)", price: 2100, duration: "1-2 Hours", panditCount: 1 },
      { name: "Engagement Puja (2 Pandits)", price: 4100, duration: "1-2 Hours", panditCount: 2 },
    ],
    samagri: [
      ...BASIC, ["Janeu", true], ["Coconut", true], ["Mango Leaves (Toran)", true], ["Brass Plate", true], ["Honey", true],
      ["Peela Cloth", false], ["Panchmewa", false], ["Additional Ritual Essentials", false],
    ],
    customerArranges: ["Fruits", "Mithai", "Fresh Flowers", "Flower Mala", "Paan"],
    seoTitle: "Engagement Puja (Sagai) — Book a Pandit | PujariDekho",
  },
];

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error("MONGODB_URI is not set");
  await mongoose.connect(uri);
  console.log(APPLY ? `APPLY (${PUBLISH ? "published" : "as drafts"})` : "DRY RUN: nothing is written (add --apply, and --publish to make them live)");

  // The existing catalogue: item name → its definition and price, exactly as already used on live pujas.
  const catalogue = new Map<string, Record<string, unknown>>();
  for (const t of await SamagriTemplateModel.find({}).lean())
    for (const i of t.includedItems) if (!catalogue.has(i.itemName.trim().toLowerCase())) catalogue.set(i.itemName.trim().toLowerCase(), i as unknown as Record<string, unknown>);
  const cities = (await PoojaModel.findOne({ slug: "satyanarayan-katha" }, "citiesAvailable").lean())?.citiesAvailable ?? [];

  for (const s of SPECS) {
    console.log(`\n=== ${s.name}  /${s.slug}`);
    if (await PoojaModel.exists({ slug: s.slug })) {
      console.log("  skip: a puja with this slug already exists");
      continue;
    }
    const category = await PoojaCategoryModel.findOne({ name: s.category });
    if (!category) throw new Error(`Category "${s.category}" not found`);
    const items = s.samagri.map(([name, required]) => {
      const found = catalogue.get(name.trim().toLowerCase());
      if (!found) throw new Error(`Samagri item "${name}" is not in the existing catalogue`);
      return { ...found, required };
    });
    const cost = items.filter((i) => i.required).reduce((n, i) => n + Number(i.estimatedPrice), 0);
    const mrp = items.filter((i) => i.required).reduce((n, i) => n + Number(i.mrp ?? i.estimatedPrice), 0);
    console.log(`  category: ${s.category} | from ₹${s.startingPrice} (market ₹${s.marketPrice}) | ${s.duration}`);
    for (const p of s.packages) console.log(`  package: ${p.name} — ₹${p.price} (${p.duration})`);
    console.log(`  samagri: ${items.filter((i) => i.required).length} included (₹${cost}) + ${items.filter((i) => !i.required).length} optional | customer arranges: ${s.customerArranges.join(", ")}`);
    console.log(`  content: ${s.vidhi.length} vidhi steps, ${s.faq.length} FAQs, ${s.benefits.length} benefits`);
    if (!APPLY) continue;

    const last = await PoojaModel.findOne({ category: category._id }, "sortOrder").sort({ sortOrder: -1 }).lean();
    const pooja = await PoojaModel.create({
      name: s.name,
      slug: s.slug,
      category: category._id,
      shortDescription: s.shortDescription,
      fullDescription: s.fullDescription,
      importance: s.importance,
      whoShouldPerform: s.whoShouldPerform,
      benefits: s.benefits,
      duration: s.duration,
      startingPrice: s.startingPrice,
      marketPrice: s.marketPrice,
      vidhiSteps: s.vidhi.map(([title, description]) => ({ title, description })),
      faq: s.faq.map(([question, answer]) => ({ question, answer })),
      packages: s.packages.map((p) => ({ ...p, salePrice: 0, samagriIncluded: false, dakshinaIncluded: false, features: [], recommended: false })),
      citiesAvailable: cities,
      sortOrder: (last?.sortOrder ?? 0) + 1,
      seo: { title: s.seoTitle, description: s.shortDescription },
      status: PUBLISH ? "published" : "draft",
    });
    const template = await SamagriTemplateModel.create({
      samagriTemplateName: `${s.name} Samagri`,
      pooja: pooja._id,
      includedItems: items,
      customerArrangeItems: s.customerArranges,
      estimatedSamagriCost: cost,
      estimatedSamagriMrp: mrp,
    });
    await PoojaModel.updateOne({ _id: pooja._id }, { $set: { samagriTemplate: template._id } });
    console.log(`  created (${PUBLISH ? "published" : "draft"})`);
  }
  await mongoose.disconnect();
}
main().catch((e) => { console.error(e); process.exit(1); });
