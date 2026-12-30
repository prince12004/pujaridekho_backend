// astronomy-engine is a CommonJS/UMD package. Depending on the Node version and
// loader (native ESM on Node 20+, tsx on Node 18), the functions are either
// named exports of the namespace or live under `.default`. Accept both so the
// panchang / kundli code works everywhere.
import * as ns from "astronomy-engine";

type AstronomyApi = typeof ns;

export const Astronomy: AstronomyApi =
  (ns as unknown as { default?: AstronomyApi }).default ?? ns;
