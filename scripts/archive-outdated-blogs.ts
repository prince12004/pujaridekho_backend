// SEO audit tasks 20/21: unpublish outdated festival posts and 301-redirect each
// to the most relevant live page (so links and rankings are not lost).
//   npx tsx scripts/archive-outdated-blogs.ts           # dry run
//   npx tsx scripts/archive-outdated-blogs.ts --apply   # write
// To bring a post back, publish it again in Admin → Blogs and delete its redirect
// in Admin → SEO Management → Redirects.
import mongoose from "mongoose";
import { config } from "dotenv";

config({ override: true });
const apply = process.argv.includes("--apply");

const ARCHIVE: Record<string, string> = {
  "diwali-2026-lakshmi-puja-muhurat": "/festivals/diwali-lakshmi-puja",
  "diwali-2025-dates": "/festivals/diwali-lakshmi-puja",
  "shardiya-navratri-2025": "/festivals/durga-puja-navratri",
  "chaitra-navratri-2025": "/festivals/durga-puja-navratri",
  "ganesh-chaturthi-puja-2025": "/festivals/ganesh-chaturthi-puja",
  "janmashtami-2025-dates": "/festivals/krishna-janmashtami-puja",
  "raksha-bandhan-2025": "/festivals/raksha-bandhan-puja",
  "nag-panchami-2025": "/poojas/rudrabhishek-pooja",
  "kawad-yatra-2025-dates": "/poojas/rudrabhishek-pooja",
  "shravan-maas-2025-dates": "/poojas/rudrabhishek-pooja",
  "book-a-pandit-ji-for-ram-navami-puja-2025": "/poojas",
};

await mongoose.connect(process.env.MONGODB_URI!);
const db = mongoose.connection.db!;
for (const [slug, to] of Object.entries(ARCHIVE)) {
  const post = await db.collection("blogs").findOne({ slug });
  if (!post) { console.log(`  ! blog ${slug} not found`); continue; }
  const target = to.startsWith("/festivals/") || to.startsWith("/poojas/")
    ? await db.collection(to.startsWith("/festivals/") ? "festivals" : "poojas").findOne({ slug: to.split("/")[2], status: "published" })
    : true;
  const dest = target ? to : "/blog";
  console.log(`${apply ? "APPLY" : "DRY  "} ${slug} (${post.status}) -> draft; 301 /blog/${slug} -> ${dest}`);
  if (!apply) continue;
  await db.collection("blogs").updateOne({ _id: post._id }, { $set: { status: "draft", updatedAt: new Date() } });
  await db.collection("seoredirects").updateOne(
    { fromPath: `/blog/${slug}` },
    { $set: { toPath: dest, statusCode: 301, isActive: true, updatedAt: new Date() }, $setOnInsert: { createdAt: new Date() } },
    { upsert: true },
  );
}
await mongoose.disconnect();
