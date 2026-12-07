/** Typed search text as a literal pattern, so "+91" or "(" can't break a query. */
export function searchPattern(value: string) {
  return value.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
