import { formatDistance, haversineDistanceM, isValidCoord } from "./geo.js";
import type { PlaceCategory, PlaceRecord } from "./types.js";

const CARDINAL_DIRS = ["北", "東北", "東", "東南", "南", "西南", "西", "西北"] as const;

const GENERIC_PLACE_NAMES = new Set([
  "便利商店",
  "加油站",
  "醫院",
  "7-Eleven",
  "7-ELEVEN",
  "全家便利商店",
  "全家",
  "萊爾富",
  "OK超商",
  "OK便利商店",
  "蝦皮店到店",
  "台灣中油",
  "中油",
  "台塑石油",
  "福德祠",
  "福德宮",
  "土地公廟",
  "土地公",
  "公園",
]);

const GENERIC_LANDMARK_NAMES = new Set([
  "便利商店",
  "加油站",
  "醫院",
  "福德祠",
  "福德宮",
  "土地公廟",
  "土地公",
  "廟",
  "公園",
  "市場",
]);

const TRANSIT_EXIT_RE = /^\d+號?(?:出)?入口$|^出入口\d*$|^出口\d*$|^[A-Z]?\d+出口$|\d+號出口$/;

function isInvalidLandmarkName(name: string): boolean {
  return GENERIC_LANDMARK_NAMES.has(name) || TRANSIT_EXIT_RE.test(name);
}

const LANDMARK_PRIORITY: Partial<Record<PlaceCategory, number>> = {
  transit: 1,
  market: 2,
  park: 3,
  hospital: 4,
  culture: 5,
};

export interface LandmarkHint {
  name: string;
  distanceM: number;
}

export function isGenericPlaceName(name: string): boolean {
  return GENERIC_PLACE_NAMES.has(name.trim());
}

export function computeBearingDeg(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const toDeg = (rad: number) => (rad * 180) / Math.PI;
  const phi1 = toRad(lat1);
  const phi2 = toRad(lat2);
  const dLambda = toRad(lng2 - lng1);
  const y = Math.sin(dLambda) * Math.cos(phi2);
  const x =
    Math.cos(phi1) * Math.sin(phi2) -
    Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

export function formatCardinalDirection(bearingDeg: number): string {
  const idx = Math.round(((bearingDeg % 360) + 360) / 45) % 8;
  return CARDINAL_DIRS[idx];
}

export function formatDistanceWithBearing(
  place: Pick<PlaceRecord, "lat" | "lng" | "distanceM" | "city">,
  refLat: number | null,
  refLng: number | null
): string {
  if (typeof place.distanceM !== "number") {
    return place.city || "";
  }
  const distText = formatDistance(place.distanceM);
  if (
    place.distanceM >= 10 &&
    refLat !== null &&
    refLng !== null &&
    isValidCoord(refLat, refLng) &&
    isValidCoord(place.lat, place.lng)
  ) {
    const bearing = computeBearingDeg(refLat, refLng, place.lat, place.lng);
    return `${formatCardinalDirection(bearing)} ${distText}`;
  }
  return distText;
}

/**
 * 從地址擷取精簡路段（移除門牌號碼與樓層，保留路名／段／巷）。
 */
export function extractRoadHint(address: string): string {
  const trimmed = address.trim();
  if (!trimmed) return "";
  const cleaned = trimmed
    .replace(/(?:地下)?\d+樓.*$/, "")
    .replace(/[-－]?\d+(?:之\d+|-\d+)?號.*$/, "")
    .replace(/[-－]?\d+(?:之\d+|-\d+)?$/, "")
    .replace(/\s+/g, "")
    .trim();
  return cleaned.length >= 2 && cleaned.length <= 16 ? cleaned : trimmed.slice(0, 14);
}

/**
 * 統計當前顯示列表中各名稱出現次數，供同名衝突判斷。
 */
export function countPlaceNames(places: Pick<PlaceRecord, "name" | "category">[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const p of places) {
    const key = `${p.category}|${p.name.trim().toLowerCase()}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

export function isDuplicateInList(
  place: Pick<PlaceRecord, "name" | "category">,
  nameCounts?: Map<string, number>
): boolean {
  if (!nameCounts) return false;
  const key = `${place.category}|${place.name.trim().toLowerCase()}`;
  return (nameCounts.get(key) ?? 0) > 1;
}

/**
 * 為候選清單尋找最近的具辨識度不同名參考地標（優先序：車站 > 市場 > 公園 > 醫院 > 文化景點）。
 */
export function resolveReferenceLandmark(
  place: PlaceRecord,
  pool: PlaceRecord[],
  maxDistM = 600
): LandmarkHint | null {
  const baseName = place.name.trim().toLowerCase();
  let best: { name: string; dist: number; prio: number } | null = null;

  for (const cand of pool) {
    if (cand.place_key === place.place_key) continue;
    const candName = cand.name.trim();
    if (!candName || candName.toLowerCase() === baseName) continue;
    if (isInvalidLandmarkName(candName)) continue;

    const prio = LANDMARK_PRIORITY[cand.category];
    if (!prio) continue;

    const dist = Math.round(haversineDistanceM(place.lat, place.lng, cand.lat, cand.lng));
    if (dist < 5 || dist > maxDistM) continue;

    if (!best) {
      best = { name: candName, dist, prio };
      continue;
    }
    // 同等距離範圍內以高優先度地標（車站／市場）勝出
    const candScore = dist + prio * 60;
    const bestScore = best.dist + best.prio * 60;
    if (candScore < bestScore) {
      best = { name: candName, dist, prio };
    }
  }

  return best ? { name: best.name, distanceM: best.dist } : null;
}

export interface PlaceDisplayText {
  title: string;
  locationText: string;
}

/**
 * 正規化台灣地址顯示：若 OSM 門牌僅填純數字結尾（如「西門路四段15」），自動補上「號」。
 */
export function formatAddressDisplay(address: string): string {
  const trimmed = address.trim();
  if (!trimmed) return "";
  if (/(?:路|街|道|段|巷|弄).*\d+(?:之\d+|-\d+)?$/.test(trimmed)) {
    return `${trimmed}號`;
  }
  return trimmed;
}

const BRAND_PREFIXES: Array<[RegExp, RegExp]> = [
  [/全家/i, /^全家(?:便利商店)?\s*/],
  [/7-Eleven|7-ELEVEN|統一超商/i, /^(?:7-Eleven|7-ELEVEN|統一超商)\s*/i],
  [/萊爾富|Hi-Life/i, /^(?:萊爾富|Hi-Life)\s*/i],
  [/OK超商|OK便利商店|OKmart/i, /^(?:OK超商|OK便利商店|OKmart|OK)\s*/i],
  [/蝦皮店到店/i, /^蝦皮店到店\s*/],
];

/**
 * 移除門市名稱中與主標題重複的品牌前綴（例如「全家便利商店」搭配「全家芳苑王功店」→「芳苑王功店」）。
 */
export function normalizeBranchDisplay(name: string, branch: string): string {
  const cleanBranch = branch.trim();
  if (!cleanBranch) return "";
  for (const [brandRe, prefixRe] of BRAND_PREFIXES) {
    if (brandRe.test(name)) {
      const stripped = cleanBranch.replace(prefixRe, "").trim();
      if (stripped.length >= 2) return stripped;
    }
  }
  return cleanBranch;
}

export function normalizeNameForDedup(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/台/g, "臺")
    .replace(/[\s·・\-_()（）]/g, "");
}

const CHAIN_GENERIC_DEDUP_NAMES = new Set([
  "7eleven",
  "全家便利商店",
  "萊爾富",
  "ok超商",
  "蝦皮店到店",
  "台灣中油",
  "台塑石油",
  "加油站",
  "便利商店",
  "醫院",
]);

function placeRichness(p: PlaceRecord): number {
  let score = 0;
  if (p.summary) score += 4;
  if (p.address) score += 2;
  if (p.branch) score += 2;
  if (p.category === "culture") score += 1;
  return score;
}

function mergePlacePair(a: PlaceRecord, b: PlaceRecord): PlaceRecord {
  const [primary, secondary] = placeRichness(b) > placeRichness(a) ? [b, a] : [a, b];
  const category =
    (primary.category === "culture" && secondary.category === "park") ||
    (primary.category === "park" && secondary.category === "culture")
      ? "culture"
      : primary.category;
  const dist =
    typeof a.distanceM === "number" && typeof b.distanceM === "number"
      ? Math.min(a.distanceM, b.distanceM)
      : (primary.distanceM ?? secondary.distanceM);
  return {
    ...primary,
    category,
    branch: primary.branch || secondary.branch || "",
    address: primary.address || secondary.address || "",
    summary: primary.summary || secondary.summary || "",
    city: primary.city || secondary.city || "",
    district: primary.district || secondary.district || "",
    distanceM: dist,
  };
}

/**
 * 執行期空間去重防線（避免即時 Overpass 補抓之 node/way 重複質心在列表重複出現）。
 */
export function deduplicatePlaces(places: PlaceRecord[]): PlaceRecord[] {
  const buckets = new Map<string, PlaceRecord[]>();
  const stage1: PlaceRecord[] = [];

  for (const p of places) {
    const nn = normalizeNameForDedup(p.name);
    const nb = normalizeNameForDedup(p.branch ?? "");
    const key = `${p.category}|${nn}|${nb}`;
    let list = buckets.get(key);
    if (!list) {
      list = [];
      buckets.set(key, list);
    }
    const thresholdM = !nb && CHAIN_GENERIC_DEDUP_NAMES.has(nn) ? 20 : 120;
    let merged = false;
    for (let i = 0; i < list.length; i++) {
      if (haversineDistanceM(list[i].lat, list[i].lng, p.lat, p.lng) <= thresholdM) {
        list[i] = mergePlacePair(list[i], p);
        merged = true;
        break;
      }
    }
    if (!merged) {
      list.push(p);
    }
  }
  for (const list of buckets.values()) {
    for (const item of list) stage1.push(item);
  }

  // Stage 2: cross-category culture + park overlap within 80m
  const cpMap = new Map<string, number[]>();
  const out: PlaceRecord[] = [];
  for (const p of stage1) {
    if (p.category !== "culture" && p.category !== "park") {
      out.push(p);
      continue;
    }
    const nn = normalizeNameForDedup(p.name);
    let idxs = cpMap.get(nn);
    if (!idxs) {
      idxs = [];
      cpMap.set(nn, idxs);
    }
    let merged = false;
    for (const idx of idxs) {
      if (
        out[idx].category !== p.category &&
        haversineDistanceM(out[idx].lat, out[idx].lng, p.lat, p.lng) <= 80
      ) {
        out[idx] = mergePlacePair(out[idx], p);
        merged = true;
        break;
      }
    }
    if (!merged) {
      idxs.push(out.length);
      out.push(p);
    }
  }

  // 僅在有距離值時重新排序（避免無 GPS 時 Infinity - Infinity 破壞穩定排序）
  if (out.some((p) => typeof p.distanceM === "number")) {
    out.sort((a, b) => (a.distanceM ?? Infinity) - (b.distanceM ?? Infinity));
  }
  return out;
}

export function buildPlaceDisplayText(
  place: PlaceRecord,
  options?: {
    isDuplicate?: boolean;
    landmark?: LandmarkHint | null;
  }
): PlaceDisplayText {
  const name = place.name.trim();
  const branch = normalizeBranchDisplay(name, place.branch ?? "");
  const rawAddress = (place.address ?? "").trim();
  const address = formatAddressDisplay(rawAddress);
  const isDup = Boolean(options?.isDuplicate);
  const generic = isGenericPlaceName(name);
  const landmark = options?.landmark ?? null;

  let title = name;
  if (branch && !name.includes(branch)) {
    title = `${name} · ${branch}`;
  } else if (rawAddress && (isDup || generic)) {
    const road = extractRoadHint(rawAddress);
    if (road && !name.includes(road)) {
      title = `${name}（${road}）`;
    }
  } else if (landmark && (isDup || generic)) {
    title = `${name}（近 ${landmark.name}）`;
  }

  const cityDistrict = [place.city, place.district].filter(Boolean).join(" ");
  let locationText = "";
  if (address) {
    locationText = [cityDistrict, address].filter(Boolean).join(" ");
  } else if (landmark && (isDup || generic || !rawAddress)) {
    locationText = cityDistrict
      ? `${cityDistrict} · 距 ${landmark.name} ${formatDistance(landmark.distanceM)}`
      : `距 ${landmark.name} ${formatDistance(landmark.distanceM)}`;
  } else if (isDup && isValidCoord(place.lat, place.lng)) {
    const coords = `${place.lat.toFixed(4)}, ${place.lng.toFixed(4)}`;
    locationText = cityDistrict ? `${cityDistrict} · ${coords}` : coords;
  } else {
    locationText = cityDistrict;
  }

  return { title, locationText };
}
