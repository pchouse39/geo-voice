import type { PlaceCategory, TownshipRecord } from "./types.js";

export function haversineDistanceM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function formatDistance(meters: number): string {
  const rounded = Math.max(0, Math.round(meters));
  if (rounded >= 1000) {
    return `${(rounded / 1000).toFixed(1)} km`;
  }
  return `${rounded} m`;
}

export function bboxMarginDeg(radiusM: number): { latDeg: number; lngDeg: number } {
  const latDeg = radiusM / 111000 + 0.002;
  const lngDeg = radiusM / 98000 + 0.002;
  return { latDeg, lngDeg };
}

export function resolveOfflineTownship(
  lat: number,
  lng: number,
  townships: TownshipRecord[]
): TownshipRecord | null {
  if (!townships.length) return null;
  let best: TownshipRecord | null = null;
  let bestDist = Infinity;
  for (const t of townships) {
    const d = haversineDistanceM(lat, lng, t.lat, t.lng);
    if (d < bestDist) {
      bestDist = d;
      best = { ...t, distanceM: Math.round(d) };
    }
  }
  return best;
}

const CATEGORY_LABELS: Record<PlaceCategory, string> = {
  culture: "文化景點",
  park: "公園綠地",
  market: "市場商圈",
  transit: "交通車站",
  hospital: "醫院診所",
  fuel: "加油站",
  convenience: "便利商店",
};

export function categoryLabel(category: PlaceCategory): string {
  return CATEGORY_LABELS[category] ?? "生活補給";
}

export function buildPlaceKey(
  category: PlaceCategory,
  lat: number,
  lng: number,
  name: string
): string {
  return `${category}|${Number(lat).toFixed(4)}|${Number(lng).toFixed(4)}|${name.trim()}`;
}
