/**
 * Checks both Firebase projects (customer app and pandit app). Sends nothing.
 *   npx tsx scripts/check-push.ts
 */
import { verifyPushCredentials } from "../src/lib/push.js";

let failed = false;
for (const project of ["user", "pandit"] as const) {
  const { ok, detail } = await verifyPushCredentials(project);
  console.log(`${ok ? "OK    " : "FAILED"} ${project} app push: ${detail}`);
  if (!ok) failed = true;
}
process.exit(failed ? 1 : 0);
