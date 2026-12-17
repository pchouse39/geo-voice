import { Capacitor, CapacitorHttp } from "@capacitor/core";
import { LocalNotifications } from "@capacitor/local-notifications";
import { Network } from "@capacitor/network";
import { buildPlaceKey, resolveOfflineTownship } from "../geo.js";
import type {
  DataManifest,
  DbDatabase,
  PlaceCategory,
  PlaceRecord,
  TownshipRecord,
  UpdateProgress,
} from "../types.js";
import { DATA_CDN_BASE_URL } from "../version.js";
import {
  getAutoSyncMode,
  getSetting,
  loadAllTownships,
  setSetting,
  upsertPlacesTransaction,
} from "./db.js";

const AUTO_SYNC_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000; // 7 天冷卻
const OVERPASS_ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
];

export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va !== vb) return va > vb ? 1 : -1;
  }
  return 0;
}

async function httpGetJson<T>(url: string, timeoutMs = 15000): Promise<T> {
  if (Capacitor.isNativePlatform()) {
    const res = await CapacitorHttp.get({
      url,
      headers: { Accept: "application/json" },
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
    const res = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

async function httpPostFormJson<T>(url: string, dataBody: string, timeoutMs = 15000): Promise<T> {
  if (Capacitor.isNativePlatform()) {
    const res = await CapacitorHttp.post({
      url,
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      data: dataBody,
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
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: dataBody,
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

async function sendLocalUpdateNotification(title: string, body: string): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  try {
    const perm = await LocalNotifications.checkPermissions();
    if (perm.display !== "granted") {
      await LocalNotifications.requestPermissions();
    }
    await LocalNotifications.schedule({
      notifications: [
        {
          id: Math.floor(Date.now() % 1000000),
          title,
          body,
        },
      ],
    });
  } catch {
    // 忽略未授權通知例外
  }
}

interface CompactRecord {
  n: string;
  c: string;
  lat: number;
  lng: number;
}

function toPlaceRows(
  items: CompactRecord[],
  townships: TownshipRecord[],
  source: string,
  legacyPoiFeed: boolean,
  updatedAt: string
): Omit<PlaceRecord, "id" | "distanceM">[] {
  const rows: Omit<PlaceRecord, "id" | "distanceM">[] = [];
  for (const item of items) {
    const name = String(item.n || "").trim();
    if (!name || typeof item.lat !== "number" || typeof item.lng !== "number") continue;
    const rawCat = String(item.c || "culture");
    const cat: PlaceCategory =
      legacyPoiFeed && rawCat === "market"
        ? "convenience"
        : (rawCat as PlaceCategory);
    const lat = Number(item.lat.toFixed(5));
    const lng = Number(item.lng.toFixed(5));
    const resolved = resolveOfflineTownship(lat, lng, townships);
    rows.push({
      place_key: buildPlaceKey(cat, lat, lng, name),
      name,
      category: cat,
      city: resolved?.city ?? "",
      district: resolved?.district ?? "",
      address: "",
      summary: "",
      lat,
      lng,
      source,
      updated_at: updatedAt,
    });
  }
  return rows;
}

/**
 * 方案 1：有網路時，從 GitHub 公開靜態檔更新全台灣文化景點與補給至手機 SQLite（自動含 Wi-Fi ＋ 7 天冷卻節流）。
 */
export async function syncStaticDatabase(
  db: DbDatabase,
  options?: {
    manual?: boolean;
    onProgress?: (p: UpdateProgress) => void;
    baseUrl?: string;
  }
): Promise<UpdateProgress> {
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
        if (Number.isFinite(elapsed) && elapsed < AUTO_SYNC_COOLDOWN_MS) {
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

    const baseUrl = (options?.baseUrl || DATA_CDN_BASE_URL).replace(/\/$/, "");
    emit({ phase: "checking", source: "static_cdn", message: "檢查遠端靜態圖資版本中..." });

    const localVer = (await getSetting(db, "data_version")) || "2026.12.16";
    const manifest = await httpGetJson<DataManifest>(`${baseUrl}/data_version.json`, 10000);
    if (!manifest?.version) {
      throw new Error("遠端版本資訊格式無效");
    }

    await setSetting(db, "last_auto_sync_at", new Date().toISOString());

    if (compareVersions(manifest.version, localVer) <= 0) {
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
      httpGetJson<CompactRecord[]>(`${baseUrl}/attractions.json`, 30000),
      httpGetJson<CompactRecord[]>(`${baseUrl}/pois.json`, 30000),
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
    const allRows = [
      ...toPlaceRows(attrList, townships, "static_cdn_attr", false, nowIso),
      ...toPlaceRows(poiList, townships, "static_cdn_poi", true, nowIso),
    ];

    const written = await upsertPlacesTransaction(db, allRows);
    await setSetting(db, "data_version", manifest.version);

    const msg = `已完成全台資料庫更新 v${manifest.version}（寫入 ${written} 筆，個人收藏保留）`;
    await sendLocalUpdateNotification("GeoVoice 離線資料庫已更新", msg);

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
}

interface OverpassElement {
  type?: string;
  id?: number;
  lat?: number;
  lon?: number;
  center?: { lat?: number; lon?: number };
  tags?: Record<string, string>;
}

function classifyOverpassElement(tags: Record<string, string>): PlaceCategory | null {
  if (
    tags.historic ||
    tags.tourism ||
    tags.amenity === "place_of_worship" ||
    tags.amenity === "arts_centre" ||
    tags.amenity === "theatre"
  ) {
    return "culture";
  }
  if (tags.leisure === "park") return "park";
  if (tags.amenity === "marketplace") return "market";
  if (tags.railway || tags.station) return "transit";
  if (tags.amenity === "hospital") return "hospital";
  if (tags.amenity === "fuel") return "fuel";
  if (tags.shop === "convenience") return "convenience";
  return null;
}

function parseOverpassElements(
  elements: OverpassElement[],
  townships: TownshipRecord[],
  updatedAt: string
): Omit<PlaceRecord, "id" | "distanceM">[] {
  const rows: Omit<PlaceRecord, "id" | "distanceM">[] = [];
  const seenKeys = new Set<string>();

  for (const el of elements) {
    const tags = el.tags ?? {};
    const elLat = el.lat ?? el.center?.lat;
    const elLng = el.lon ?? el.center?.lon;
    if (typeof elLat !== "number" || typeof elLng !== "number") continue;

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
    const name = (tags.name || tags["name:zh"] || tags.brand || fallbackName).trim();
    if (!name) continue;

    const rLat = Number(elLat.toFixed(5));
    const rLng = Number(elLng.toFixed(5));
    const placeKey = buildPlaceKey(category, rLat, rLng, name);
    if (seenKeys.has(placeKey)) continue;
    seenKeys.add(placeKey);

    const township = resolveOfflineTownship(rLat, rLng, townships);
    const addrParts = [tags["addr:street"], tags["addr:housenumber"]].filter(Boolean);
    rows.push({
      place_key: placeKey,
      name,
      category,
      city: township?.city ?? "",
      district: township?.district ?? "",
      address: addrParts.join(""),
      summary: tags.description || tags.wikipedia || "",
      lat: rLat,
      lng: rLng,
      source: "overpass_local",
      updated_at: updatedAt,
    });
  }

  return rows;
}

/**
 * 方案 2：有網路時，直接以目前 GPS 向公開 Overpass 節點手動補抓方圓 3 km 最新文化景點與補給寫回手機 SQLite。
 */
export async function syncLocalAreaOverpass(
  db: DbDatabase,
  lat: number,
  lng: number,
  radiusM = 3000,
  onProgress?: (p: UpdateProgress) => void
): Promise<UpdateProgress> {
  const emit = (p: UpdateProgress): UpdateProgress => {
    onProgress?.(p);
    return p;
  };

  emit({
    phase: "downloading",
    source: "overpass_local",
    message: `向公開圖資節點查詢周邊 ${Math.round(radiusM / 1000)} km 最新資料...`,
  });

  const query = `
[out:json][timeout:18];
(
  nwr["historic"]["name"](around:${radiusM},${lat},${lng});
  nwr["tourism"~"^(attraction|museum|monument|memorial|viewpoint|artwork|theme_park)$"]["name"](around:${radiusM},${lat},${lng});
  nwr["amenity"~"^(place_of_worship|arts_centre|theatre|hospital|marketplace|fuel)$"](around:${radiusM},${lat},${lng});
  nwr["leisure"="park"]["name"](around:${radiusM},${lat},${lng});
  nwr["shop"="convenience"](around:${radiusM},${lat},${lng});
  nwr["railway"~"^(station|halt|subway_entrance)$"]["name"](around:${radiusM},${lat},${lng});
  nwr["station"~"^(subway|light_rail)$"]["name"](around:${radiusM},${lat},${lng});
);
out center;`.trim();

  const body = `data=${encodeURIComponent(query)}`;
  let payload: { elements?: OverpassElement[] } | null = null;
  let lastErr = "無回應";

  for (const endpoint of OVERPASS_ENDPOINTS) {
    try {
      payload = await httpPostFormJson<{ elements?: OverpassElement[] }>(endpoint, body, 15000);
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
  const rows = parseOverpassElements(payload.elements, townships, new Date().toISOString());

  emit({
    phase: "importing",
    source: "overpass_local",
    message: `寫入 ${rows.length} 筆周邊即時圖資至手機 SQLite...`,
  });

  const written = await upsertPlacesTransaction(db, rows);
  const msg = `本區補抓完成：寫入 ${written} 筆景點與補給資料`;
  await sendLocalUpdateNotification("GeoVoice 本區圖資補抓完成", msg);

  return emit({
    phase: "updated",
    source: "overpass_local",
    added: written,
    message: msg,
  });
}
