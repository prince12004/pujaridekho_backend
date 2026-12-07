// Admin date filters are picked in India; the server runs in UTC. These turn
// YYYY-MM-DD (inclusive, IST) into the matching instants.
const DAY_MS = 24 * 60 * 60 * 1000;

export function istDateRange(from?: string, to?: string) {
  const range: { $gte?: Date; $lt?: Date } = {};
  if (from) range.$gte = new Date(`${from}T00:00:00+05:30`);
  if (to) range.$lt = new Date(new Date(`${to}T00:00:00+05:30`).getTime() + DAY_MS);
  return range.$gte || range.$lt ? range : null;
}
