import { Capacitor, CapacitorHttp } from "@capacitor/core";
import { LocalNotifications } from "@capacitor/local-notifications";
import { Network } from "@capacitor/network";
import {
  buildPlaceKey,
  isValidCoord,
  normalizeCategory,
  normalizeTaiwanCity,
  resolveNearestTownshipFast,
} from "../geo.js";
import { formatAddressDisplay } from "../place_display.js";
import type {
  DataManifest,
  DbDatabase,
  PlaceCategory,
  PlaceRecord,
  TownshipRecord,
  UpdateProgress,
} from "../types.js";
import { BUNDLED_DATA_VERSION, DATA_CDN_BASE_URL } from "../version.js";
import {
  getAutoSyncMode,
  getSetting,
  loadAllTownships,
  setSetting,
  upsertPlacesTransaction,
} from "./db.js";

const AUTO_SYNC_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;
const CHUNK_YIELD_SIZE = 2000;
const OVERPASS_ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
];
const SEMVER_PART_RE = /^\d+$/;

let nextNotificationId = 1000;
let activeSyncLock: Promise<unknown> = Promise.resolve();

function withSyncLock<T>(task: () => Promise<T>): Promise<T> {
  const next = activeSyncLock.then(task, task);
  activeSyncLock = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function assertHttpsUrl(url: string): string {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:") {
    throw new Error("僅允許 HTTPS 來源網址");
  }
  return parsed.toString().replace(/\/$/, "");
}

async function yieldToEventLoop(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

export function compareVersions(a: string, b: string): number {
  const parse = (v: string): number[] =>
    v
      .trim()
      .split(".")
      .map((part) => (SEMVER_PART_RE.test(part) ? Number(part) : 0));

  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va !== vb) return va > vb ? 1 : -1;
  }
  return 0;
}

async function httpRequestJson<T>(options: {
  url: string;
  method: "GET" | "POST";
  body?: string;
  timeoutMs?: number;
}): Promise<T> {
  const timeoutMs = options.timeoutMs ?? 15000;
  const headers: Record<string, string> =
    options.method === "POST"
      ? { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" }
      : { Accept: "application/json" };

  if (Capacitor.isNativePlatform()) {
    const res =
      options.method === "POST"
        ? await CapacitorHttp.post({
            url: options.url,
            headers,
            data: options.body ?? "",
            connectTimeout: timeoutMs,
            readTimeout: timeoutMs,
          })
        : await CapacitorHttp.get({
            url: options.url,
            headers,
            connectTimeout: timeoutMs,
            readTimeout: timeoutMs,
          });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`HTTP ${res.status}`);
    }
    return (typeof res.data === "string" ? JSON.parse(res.data) : res.data) as T;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(options.url, {
      method: options.method,
      headers,
      body: options.method === "POST" ? options.body : undefined,
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

async function sendLocalUpdateNotification(
  title: string,
  body: string,
  requestIfMissing: boolean
): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  try {
    let perm = await LocalNotifications.checkPermissions();
    if (perm.display !== "granted") {
      if (!requestIfMissing) return;
      perm = await LocalNotifications.requestPermissions();
      if (perm.display !== "granted") return;
    }
    nextNotificationId = (nextNotificationId % 999999) + 1;
    await LocalNotifications.schedule({
      notifications: [{ id: nextNotificationId, title, body }],
    });
  } catch {
    // 忽略平台通知限制例外
  }
}

interface CompactRecord {
  n: string;
  c: string;
  lat: number;
  lng: number;
  b?: string;
  a?: string;
  d?: string;
  ci?: string;
  s?: string;
}

async function toPlaceRows(
  items: CompactRecord[],
  townships: TownshipRecord[],
  source: string,
  legacyPoiFeed: boolean,
  updatedAt: string
): Promise<Omit<PlaceRecord, "id" | "distanceM">[]> {
  const rows: Omit<PlaceRecord, "id" | "distanceM">[] = [];
  const seenKeys = new Set<string>();

  for (let i = 0; i < items.length; i++) {
    if (i > 0 && i % CHUNK_YIELD_SIZE === 0) {
      await yieldToEventLoop();
    }
    const item = items[i];
    const name = String(item?.n ?? "").trim();
    if (
      !name ||
      !item ||
      typeof item.lat !== "number" ||
      typeof item.lng !== "number" ||
      !isValidCoord(item.lat, item.lng)
    ) {
      continue;
    }

    const rawCat = legacyPoiFeed && item.c === "market" ? "convenience" : item.c;
    const cat = normalizeCategory(rawCat, legacyPoiFeed ? "convenience" : "culture");
    const lat = Number(item.lat.toFixed(5));
    const lng = Number(item.lng.toFixed(5));
    const placeKey = buildPlaceKey(cat, lat, lng, name);
    if (seenKeys.has(placeKey)) continue;
    seenKeys.add(placeKey);

    const resolved = resolveNearestTownshipFast(lat, lng, townships);
    const osmCity = normalizeTaiwanCity(item.ci);
    const osmDist = String(item.d ?? "").trim();
    const rawBranch = String(item.b ?? "").trim();
    const branch = rawBranch && rawBranch !== name && !name.includes(rawBranch) ? rawBranch : "";
    const address = formatAddressDisplay(String(item.a ?? ""));
    const summary = String(item.s ?? "").trim();
    rows.push({
      place_key: placeKey,
      name,
      branch,
      category: cat,
      city: osmCity || resolved?.city || "",
      district: osmDist || resolved?.district || "",
      address,
      summary,
      lat,
      lng,
      source,
      updated_at: updatedAt,
    });
  }
  return rows;
}

/**
 * 軌道一：有網路時，從 GitHub 公開靜態檔更新全台灣文化景點與補給至手機 SQLite（自動含 Wi-Fi ＋ 7 天冷卻節流）。
 */
export async function syncStaticDatabase(
  db: DbDatabase,
  options?: {
    manual?: boolean;
    onProgress?: (p: UpdateProgress) => void;
    baseUrl?: string;
  }
): Promise<UpdateProgress> {
  return withSyncLock(async () => {
    const manual = options?.manual ?? false;
    const emit = (p: UpdateProgress): UpdateProgress => {
      options?.onProgress?.(p);
      return p;
    };

    try {
      if (!manual) {
        const mode = await getAutoSyncMode(db);
        if (mode === "off") {
          return emit({ phase: "idle", source: "static_cdn", message: "已關閉自動檢查更新" });
        }
        const lastCheck = await getSetting(db, "last_auto_sync_at");
        if (lastCheck) {
          const elapsed = Date.now() - new Date(lastCheck).getTime();
          if (Number.isFinite(elapsed) && elapsed >= 0 && elapsed < AUTO_SYNC_COOLDOWN_MS) {
            return emit({ phase: "idle", source: "static_cdn", message: "尚未達自動檢查週期" });
          }
        }
        if (Capacitor.isNativePlatform()) {
          const net = await Network.getStatus();
          if (!net.connected) {
            return emit({ phase: "idle", source: "static_cdn", message: "無網路連線，維持單機運作" });
          }
          if (mode === "wifi" && net.connectionType !== "wifi") {
            return emit({ phase: "idle", source: "static_cdn", message: "等待 Wi-Fi 環境後自動更新" });
          }
        }
      }

      const rawBase = options?.baseUrl || DATA_CDN_BASE_URL;
      const baseUrl = assertHttpsUrl(rawBase);
      emit({ phase: "checking", source: "static_cdn", message: "檢查遠端靜態圖資版本中..." });

      const localVer = (await getSetting(db, "data_version")) || BUNDLED_DATA_VERSION;
      const manifest = await httpRequestJson<DataManifest>({
        url: `${baseUrl}/data_version.json`,
        method: "GET",
        timeoutMs: 10000,
      });
      if (!manifest?.version || typeof manifest.version !== "string") {
        throw new Error("遠端版本資訊格式無效");
      }

      if (compareVersions(manifest.version, localVer) <= 0) {
        await setSetting(db, "last_auto_sync_at", new Date().toISOString());
        return emit({
          phase: "up_to_date",
          source: "static_cdn",
          version: localVer,
          message: `手機離線資料庫已是最新 v${localVer}`,
        });
      }

      emit({
        phase: "downloading",
        source: "static_cdn",
        version: manifest.version,
        message: `下載新版圖資 v${manifest.version} 中...`,
      });

      const [attrList, poiList, townships] = await Promise.all([
        httpRequestJson<CompactRecord[]>({
          url: `${baseUrl}/attractions.json`,
          method: "GET",
          timeoutMs: 30000,
        }),
        httpRequestJson<CompactRecord[]>({
          url: `${baseUrl}/pois.json`,
          method: "GET",
          timeoutMs: 30000,
        }),
        loadAllTownships(db),
      ]);

      if (!Array.isArray(attrList) || !attrList.length || !Array.isArray(poiList) || !poiList.length) {
        throw new Error("下載之圖資內容空白");
      }

      emit({
        phase: "importing",
        source: "static_cdn",
        version: manifest.version,
        message: `寫入手機 SQLite 交易中（共 ${attrList.length + poiList.length} 筆）...`,
      });

      const nowIso = new Date().toISOString();
      const attrRows = await toPlaceRows(attrList, townships, "static_cdn_attr", false, nowIso);
      const poiRows = await toPlaceRows(poiList, townships, "static_cdn_poi", true, nowIso);
      const allRows = [...attrRows, ...poiRows];
      if (!allRows.length) {
        throw new Error("驗證後無任何有效圖資紀錄");
      }

      const written = await upsertPlacesTransaction(db, allRows, async () => {
        await setSetting(db, "data_version", manifest.version);
        await setSetting(db, "last_auto_sync_at", nowIso);
      });

      const msg = `已完成全台資料庫更新 v${manifest.version}（寫入 ${written} 筆，個人收藏保留）`;
      await sendLocalUpdateNotification("GeoVoice 離線資料庫已更新", msg, manual);

      return emit({
        phase: "updated",
        source: "static_cdn",
        added: written,
        version: manifest.version,
        message: msg,
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : "網路異常";
      return emit({
        phase: "error",
        source: "static_cdn",
        message: `靜態更新檢查失敗（${reason}），維持既有手機資料庫`,
      });
    }
  });
}

interface OverpassElement {
  type?: string;
  id?: number;
  lat?: number;
  lon?: number;
  center?: { lat?: number; lon?: number };
  tags?: Record<string, string>;
}

const TRANSIT_EXIT_RE = /^\d+號?(?:出)?入口$|^出入口\d*$|^出口\d*$|^[A-Z]?\d+出口$|\d+號出口$/;

function normalizeBrandName(category: PlaceCategory, rawName: string): string {
  const n = rawName.trim();
  if (category === "fuel" && (n === "CPC" || n === "中油" || n === "中油加油站")) return "台灣中油";
  if (category === "convenience" && (n === "OK" || n === "OK便利商店")) return "OK超商";
  if (category === "convenience" && n === "全家") return "全家便利商店";
  return n;
}

function buildTagSummary(tags: Record<string, string>, category: PlaceCategory): string {
  if (tags.description?.trim()) return tags.description.trim().slice(0, 120);
  const parts: string[] = [];
  if (category === "culture") {
    const hMap: Record<string, string> = {
      monument: "歷史紀念碑／古蹟",
      memorial: "紀念設施",
      castle: "城堡／古城",
      ruins: "歷史遺址",
      archaeological_site: "考古遺址",
      building: "歷史建築",
      shrine: "神社遺蹟",
    };
    const tMap: Record<string, string> = {
      museum: "博物館／展館",
      attraction: "觀光景點",
      viewpoint: "觀景台",
      artwork: "公共藝術",
      theme_park: "主題園區",
      monument: "紀念地標",
      memorial: "紀念館／碑",
    };
    if (tags.historic && hMap[tags.historic]) parts.push(hMap[tags.historic]);
    else if (tags.tourism && tMap[tags.tourism]) parts.push(tMap[tags.tourism]);
    else if (tags.amenity === "place_of_worship") parts.push("宗教廟宇／教堂");
    else if (tags.amenity === "arts_centre") parts.push("藝文中心");
    else if (tags.amenity === "theatre") parts.push("展演劇場");
    if (tags.deity?.trim()) parts.push(`主祀 ${tags.deity.trim()}`);
  } else if (category === "hospital" && tags.emergency === "yes") {
    parts.push("附設急診服務");
  }
  return parts.join(" · ");
}

function classifyOverpassElement(tags: Record<string, string>): PlaceCategory | null {
  if (
    tags.historic ||
    ["attraction", "museum", "monument", "memorial", "viewpoint", "artwork", "theme_park"].includes(
      tags.tourism || ""
    ) ||
    tags.amenity === "place_of_worship" ||
    tags.amenity === "arts_centre" ||
    tags.amenity === "theatre"
  ) {
    return "culture";
  }
  if (tags.leisure === "park") return "park";
  if (tags.amenity === "marketplace") return "market";
  if (
    (tags.railway === "station" || tags.railway === "halt" || tags.station === "subway" || tags.station === "light_rail")
  ) {
    return "transit";
  }
  if (tags.amenity === "hospital") return "hospital";
  if (tags.amenity === "fuel") return "fuel";
  if (tags.shop === "convenience") return "convenience";
  return null;
}

async function parseOverpassElements(
  elements: OverpassElement[],
  townships: TownshipRecord[],
  updatedAt: string
): Promise<Omit<PlaceRecord, "id" | "distanceM">[]> {
  const rows: Omit<PlaceRecord, "id" | "distanceM">[] = [];
  const seenKeys = new Set<string>();

  for (let i = 0; i < elements.length; i++) {
    if (i > 0 && i % CHUNK_YIELD_SIZE === 0) {
      await yieldToEventLoop();
    }
    const el = elements[i];
    const tags = el.tags ?? {};
    const elLat = el.lat ?? el.center?.lat;
    const elLng = el.lon ?? el.center?.lon;
    if (typeof elLat !== "number" || typeof elLng !== "number" || !isValidCoord(elLat, elLng)) {
      continue;
    }

    const category = classifyOverpassElement(tags);
    if (!category) continue;

    const fallbackName =
      category === "convenience"
        ? "便利商店"
        : category === "fuel"
          ? "加油站"
          : category === "hospital"
            ? "醫院"
            : "";
    const rawName = (tags.name || tags["name:zh"] || tags.brand || fallbackName).trim();
    if (!rawName) continue;
    if (category === "transit" && TRANSIT_EXIT_RE.test(rawName)) continue;
    const name = normalizeBrandName(category, rawName);

    const rLat = Number(elLat.toFixed(5));
    const rLng = Number(elLng.toFixed(5));
    const placeKey = buildPlaceKey(category, rLat, rLng, name);
    if (seenKeys.has(placeKey)) continue;
    seenKeys.add(placeKey);

    const township = resolveNearestTownshipFast(rLat, rLng, townships);
    const osmCity = normalizeTaiwanCity(tags["addr:city"]);
    const osmDist = (tags["addr:district"] || tags["addr:suburb"] || "").trim();
    const rawBranch = (tags.branch || tags["name:branch"] || "").trim();
    const branch = rawBranch && rawBranch !== name && !name.includes(rawBranch) ? rawBranch : "";
    const addrParts = [tags["addr:street"], tags["addr:housenumber"]].filter(Boolean);
    const address = formatAddressDisplay(addrParts.join(""));
    const summary = buildTagSummary(tags, category);
    rows.push({
      place_key: placeKey,
      name,
      branch,
      category,
      city: osmCity || township?.city || "",
      district: osmDist || township?.district || "",
      address,
      summary,
      lat: rLat,
      lng: rLng,
      source: "overpass_local",
      updated_at: updatedAt,
    });
  }

  return rows;
}

/**
 * 軌道二：有網路時，直接以目前 GPS 向公開 Overpass 節點手動補抓方圓 3 km 最新文化景點與補給寫回手機 SQLite。
 */
export async function syncLocalAreaOverpass(
  db: DbDatabase,
  lat: number,
  lng: number,
  radiusM = 3000,
  onProgress?: (p: UpdateProgress) => void
): Promise<UpdateProgress> {
  return withSyncLock(async () => {
    const emit = (p: UpdateProgress): UpdateProgress => {
      onProgress?.(p);
      return p;
    };

    if (!isValidCoord(lat, lng)) {
      return emit({
        phase: "error",
        source: "overpass_local",
        message: "座標無效，無法執行區域補抓",
      });
    }
    const safeRadius = Math.max(100, Math.min(10000, Math.round(Number(radiusM) || 3000)));
    const safeLat = Number(lat.toFixed(6));
    const safeLng = Number(lng.toFixed(6));

    emit({
      phase: "downloading",
      source: "overpass_local",
      message: `向公開圖資節點查詢周邊 ${(safeRadius / 1000).toFixed(1)} km 最新資料...`,
    });

    const query = `
[out:json][timeout:18];
(
  nwr["historic"]["name"](around:${safeRadius},${safeLat},${safeLng});
  nwr["tourism"~"^(attraction|museum|monument|memorial|viewpoint|artwork|theme_park)$"]["name"](around:${safeRadius},${safeLat},${safeLng});
  nwr["amenity"~"^(place_of_worship|arts_centre|theatre|hospital|marketplace|fuel)$"](around:${safeRadius},${safeLat},${safeLng});
  nwr["leisure"="park"]["name"](around:${safeRadius},${safeLat},${safeLng});
  nwr["shop"="convenience"](around:${safeRadius},${safeLat},${safeLng});
  nwr["railway"~"^(station|halt)$"]["name"](around:${safeRadius},${safeLat},${safeLng});
  nwr["station"~"^(subway|light_rail)$"]["name"](around:${safeRadius},${safeLat},${safeLng});
);
out center;`.trim();

    const body = `data=${encodeURIComponent(query)}`;
    let payload: { elements?: OverpassElement[] } | null = null;
    let lastErr = "無回應";

    for (const endpoint of OVERPASS_ENDPOINTS) {
      try {
        payload = await httpRequestJson<{ elements?: OverpassElement[] }>({
          url: endpoint,
          method: "POST",
          body,
          timeoutMs: 15000,
        });
        if (payload && Array.isArray(payload.elements)) break;
      } catch (err) {
        lastErr = err instanceof Error ? err.message : "連線逾時";
      }
    }

    if (!payload || !Array.isArray(payload.elements)) {
      return emit({
        phase: "error",
        source: "overpass_local",
        message: `區域補抓失敗（${lastErr}），目前仍使用本機資料庫`,
      });
    }

    const townships = await loadAllTownships(db);
    const rows = await parseOverpassElements(payload.elements, townships, new Date().toISOString());

    emit({
      phase: "importing",
      source: "overpass_local",
      message: `寫入 ${rows.length} 筆周邊即時圖資至手機 SQLite...`,
    });

    const written = await upsertPlacesTransaction(db, rows);
    const msg = `本區補抓完成：寫入 ${written} 筆景點與補給資料`;
    await sendLocalUpdateNotification("GeoVoice 本區圖資補抓完成", msg, true);

    return emit({
      phase: "updated",
      source: "overpass_local",
      added: written,
      message: msg,
    });
  });
}
