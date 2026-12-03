export interface PujaItemLike {
  name?: string | null;
  packageName?: string | null;
  quantity?: number | null;
}

/** One label per puja on a booking ("Rudrabhishek ×2"); just the main name for ordinary bookings. */
export function pujaLabels(booking: { pujaItems?: PujaItemLike[] | null }, mainName: string): string[] {
  const items = booking.pujaItems ?? [];
  if (!items.length) return [mainName];
  return items.map((i) => ((i.quantity ?? 1) > 1 ? `${i.name} ×${i.quantity}` : String(i.name ?? mainName)));
}

/** "Satyanarayan Katha + Griha Pravesh Puja" — or just the puja name when there is only one. */
export function joinPujaNames(mainName: string, booking: { pujaItems?: PujaItemLike[] | null }): string {
  return pujaLabels(booking, mainName).join(" + ");
}
