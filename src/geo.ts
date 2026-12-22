import type { PlaceCategory, TownshipRecord } from "./types.js";

export const VALID_CATEGORIES = new Set<PlaceCategory>([
  "culture",
  "park",
  "market",
  "transit",
  "hospital",
  "fuel",
  "convenience",
]);

export const TAIWAN_CITIES = new Set<string>([
  "臺北市",
  "新北市",
  "基隆市",
  "桃園市",
  "新竹市",
  "新竹縣",
  "苗栗縣",
  "臺中市",
  "彰化縣",
  "南投縣",
  "雲林縣",
  "嘉義市",
  "嘉義縣",
  "臺南市",
  "高雄市",
  "屏東縣",
  "宜蘭縣",
  "花蓮縣",
  "臺東縣",
  "澎湖縣",
  "金門縣",
  "連江縣",
]);

export function normalizeTaiwanCity(raw: unknown): string {
  const s = String(raw ?? "").trim().replace(/台/g, "臺");
  return TAIWAN_CITIES.has(s) ? s : "";
}

export function isValidCoord(lat: unknown, lng: unknown): boolean {
  return (
    typeof lat === "number" &&
    typeof lng === "number" &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

export function normalizeCategory(raw: unknown, fallback: PlaceCategory): PlaceCategory {
  if (typeof raw === "string" && VALID_CATEGORIES.has(raw as PlaceCategory)) {
    return raw as PlaceCategory;
  }
  return fallback;
}

export function sanitizeText(value: unknown, maxLen = 500): string {
  return String(value ?? "").trim().slice(0, maxLen);
}

/**
 * 與 Python Decimal ROUND_HALF_UP 一致的小數四捨五入（避免浮點邊界與銀行家捨入法不一致）。
 */
export function roundHalfUp(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  const scaled = value * factor;
  const rounded = scaled >= 0 ? Math.floor(scaled + 0.5 + 1e-12) : Math.ceil(scaled - 0.5 - 1e-12);
  return rounded / factor;
}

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

export function bboxMarginDeg(radiusM: number, refLat = 23.5): { latDeg: number; lngDeg: number } {
  const safeRadius = Math.max(0, radiusM);
  const latDeg = safeRadius / 111000 + 0.002;
  const cosLat = Math.max(0.1, Math.cos((refLat * Math.PI) / 180));
  const lngDeg = safeRadius / (111320 * cosLat) + 0.002;
  return { latDeg, lngDeg };
}

/**
 * 快速最近鄉鎮區錨點查詢（使用 cos(lat) 校正之平面距離平方，免重複執行三角函數 Haversine）。
 */
export function resolveNearestTownshipFast(
  lat: number,
  lng: number,
  townships: TownshipRecord[]
): TownshipRecord | null {
  if (!townships.length) return null;
  const cosLat = Math.cos((lat * Math.PI) / 180);
  let best: TownshipRecord | null = null;
  let bestScore = Infinity;
  for (const t of townships) {
    const dLat = lat - t.lat;
    const dLng = (lng - t.lng) * cosLat;
    const score = dLat * dLat + dLng * dLng;
    if (score < bestScore) {
      bestScore = score;
      best = t;
    }
  }
  return best;
}

export function resolveOfflineTownship(
  lat: number,
  lng: number,
  townships: TownshipRecord[]
): TownshipRecord | null {
  const best = resolveNearestTownshipFast(lat, lng, townships);
  if (!best) return null;
  const dist = Math.round(haversineDistanceM(lat, lng, best.lat, best.lng));
  return { ...best, distanceM: dist };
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
  const rLat = roundHalfUp(Number(lat), 4).toFixed(4);
  const rLng = roundHalfUp(Number(lng), 4).toFixed(4);
  return `${category}|${rLat}|${rLng}|${name.trim()}`;
}
