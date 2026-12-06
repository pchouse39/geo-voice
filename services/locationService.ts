import * as Location from 'expo-location';
import { SPATIAL_CONFIG } from './spatialConfig';
import { haversineDistanceM } from './memoryService';

export interface GeoPoint {
  lat: number;
  lng: number;
}

export interface WikiLandmark {
  pageid: number;
  title: string;
  lat: number;
  lng: number;
  distanceM: number;
  bearingDeg: number;
  angleDiffDeg: number;
  isInSight: boolean;
}

export interface OsmPoi {
  id: string;
  name: string;
  category:
    | 'building'
    | 'hospital'
    | 'transit'
    | 'fuel'
    | 'park'
    | 'school'
    | 'market';
  lat: number;
  lng: number;
  distanceM: number;
  bearingDeg: number;
  angleDiffDeg: number;
  isInSight: boolean;
  levels?: number;
  tags?: Record<string, string>;
}

export interface ReverseGeocodeInfo {
  city: string;
  district: string;
  road: string;
  suburb: string;
  displayName: string;
}

export interface SensorSnapshot {
  lat: number;
  lng: number;
  accuracyM: number | null;
  headingDeg: number | null;
  compassCalibrated: boolean;
  canUseDirectionalLock: boolean;
  rawSpeedKmh: number | null;
  filteredSpeedKmh: number;
  isHighSpeed: boolean;
  timestamp: number;
}

export interface SpatialEnvironmentData {
  sensor: SensorSnapshot;
  address: ReverseGeocodeInfo;
  wikiLandmarks: WikiLandmark[];
  hotspotPois: OsmPoi[];
  osmBuildings: OsmPoi[];
  livingFacilities: OsmPoi[];
  cacheHit: boolean;
}

interface RawSpatialCache {
  lat: number;
  lng: number;
  timestamp: number;
  address: ReverseGeocodeInfo;
  rawWiki: Array<{ pageid: number; title: string; lat: number; lng: number }>;
  rawOsm: Array<{
    id: string;
    name: string;
    category: OsmPoi['category'];
    lat: number;
    lng: number;
    levels?: number;
    tags?: Record<string, string>;
  }>;
}

interface SpeedFilterState {
  lastLat: number | null;
  lastLng: number | null;
  lastTimestamp: number | null;
  emaSpeedKmh: number;
}

let spatialCache: RawSpatialCache | null = null;
const speedState: SpeedFilterState = {
  lastLat: null,
  lastLng: null,
  lastTimestamp: null,
  emaSpeedKmh: 0,
};

export function calculateBearing(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const toDeg = (r: number) => (r * 180) / Math.PI;
  const phi1 = toRad(lat1);
  const phi2 = toRad(lat2);
  const dLambda = toRad(lng2 - lng1);

  const y = Math.sin(dLambda) * Math.cos(phi2);
  const x =
    Math.cos(phi1) * Math.sin(phi2) -
    Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

export function calculateAngleDifference(a: number, b: number): number {
  const diff = Math.abs(a - b) % 360;
  return diff > 180 ? 360 - diff : diff;
}

/**
 * 三級速度突波濾波器：
 * 1. 精度驗證（accuracy > 25m 或速度負值直接捨棄）
 * 2. 物理極速上限（> 150 km/h 視為 GPS 漂移）
 * 3. 時空位移交叉驗證 + EMA 平滑
 */
function filterSpeedKmh(
  lat: number,
  lng: number,
  accuracyM: number | null,
  rawSpeedMs: number | null,
  now: number
): { rawSpeedKmh: number | null; filteredSpeedKmh: number } {
  const rawSpeedKmh =
    rawSpeedMs !== null && rawSpeedMs >= 0 ? rawSpeedMs * 3.6 : null;

  let candidateSpeedKmh: number | null = null;

  // 第一級：精度驗證 + 第二級：物理極速上限
  const accuracyValid =
    accuracyM !== null && accuracyM <= SPATIAL_CONFIG.GPS_ACCURACY_THRESHOLD_M;
  if (
    accuracyValid &&
    rawSpeedKmh !== null &&
    rawSpeedKmh <= SPATIAL_CONFIG.MAX_PHYSICAL_SPEED_KMH
  ) {
    candidateSpeedKmh = rawSpeedKmh;
  }

  // 第三級：時空位移交叉驗證
  if (
    speedState.lastLat !== null &&
    speedState.lastLng !== null &&
    speedState.lastTimestamp !== null
  ) {
    const dtSec = (now - speedState.lastTimestamp) / 1000;
    if (dtSec >= SPATIAL_CONFIG.MIN_DISPLACEMENT_TIME_SEC) {
      const distM = haversineDistanceM(
        speedState.lastLat,
        speedState.lastLng,
        lat,
        lng
      );
      const displacementSpeedKmh = (distM / dtSec) * 3.6;

      if (
        displacementSpeedKmh <= SPATIAL_CONFIG.MAX_STEP_DISPLACEMENT_SPEED_KMH
      ) {
        if (candidateSpeedKmh === null) {
          candidateSpeedKmh = displacementSpeedKmh;
        } else {
          // 若瞬時速度與位移速度落差過大，取兩者加權折衷以抑制突波
          const delta = Math.abs(candidateSpeedKmh - displacementSpeedKmh);
          if (delta > 35) {
            candidateSpeedKmh =
              candidateSpeedKmh * 0.4 + displacementSpeedKmh * 0.6;
          }
        }
      }
    }
  }

  if (accuracyValid || speedState.lastTimestamp === null) {
    speedState.lastLat = lat;
    speedState.lastLng = lng;
    speedState.lastTimestamp = now;
  }

  if (candidateSpeedKmh !== null) {
    const alpha = SPATIAL_CONFIG.SPEED_EMA_ALPHA;
    speedState.emaSpeedKmh =
      speedState.emaSpeedKmh === 0
        ? candidateSpeedKmh
        : alpha * candidateSpeedKmh + (1 - alpha) * speedState.emaSpeedKmh;
  }

  return {
    rawSpeedKmh,
    filteredSpeedKmh: Math.round(speedState.emaSpeedKmh * 10) / 10,
  };
}

async function fetchWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs = SPATIAL_CONFIG.API_TIMEOUT_MS
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchNominatimAddress(
  lat: number,
  lng: number
): Promise<ReverseGeocodeInfo> {
  const url = `${SPATIAL_CONFIG.NOMINATIM_REVERSE_URL}?format=jsonv2&lat=${lat}&lon=${lng}&accept-language=zh-TW&zoom=18`;
  const res = await fetchWithTimeout(url, {
    headers: {
      'User-Agent': SPATIAL_CONFIG.NOMINATIM_USER_AGENT,
      Accept: 'application/json',
    },
  });
  if (!res.ok) {
    throw new Error(`Nominatim HTTP ${res.status}`);
  }
  const data = await res.json();
  const addr = data?.address ?? {};
  const city = addr.city || addr.county || addr.state || '';
  const district =
    addr.city_district || addr.district || addr.town || addr.village || '';
  const road = addr.road || addr.pedestrian || addr.footway || '';
  const suburb = addr.suburb || addr.neighbourhood || addr.quarter || '';

  return {
    city,
    district,
    road,
    suburb,
    displayName: [city, district, road].filter(Boolean).join(' ') || '未知區域',
  };
}

export async function fetchWikiGeoSearch(
  lat: number,
  lng: number,
  radiusM: number = SPATIAL_CONFIG.NEARBY_SCAN_RADIUS_M,
  limit = 10
): Promise<Array<{ pageid: number; title: string; lat: number; lng: number }>> {
  const params = new URLSearchParams({
    action: 'query',
    list: 'geosearch',
    gscoord: `${lat}|${lng}`,
    gsradius: String(Math.min(radiusM, 10000)),
    gslimit: String(limit),
    format: 'json',
    origin: '*',
  });
  const res = await fetchWithTimeout(
    `${SPATIAL_CONFIG.WIKI_GEOSEARCH_URL}?${params.toString()}`
  );
  if (!res.ok) {
    throw new Error(`Wiki GeoSearch HTTP ${res.status}`);
  }
  const data = await res.json();
  const list = data?.query?.geosearch;
  if (!Array.isArray(list)) return [];
  return list.map((item: { pageid: number; title: string; lat: number; lon: number }) => ({
    pageid: item.pageid,
    title: item.title,
    lat: item.lat,
    lng: item.lon,
  }));
}

async function fetchOverpassCompound(
  lat: number,
  lng: number
): Promise<RawSpatialCache['rawOsm']> {
  const rScan = SPATIAL_CONFIG.NEARBY_SCAN_RADIUS_M;
  const rBuilding = SPATIAL_CONFIG.COMMUNITY_LOCK_RADIUS_M;

  // 單次複合查詢：社區大樓 (250m)、載客熱點（醫院/車站/學校/商場）、司機補給點（公園/加油站/公廁/超商）
  const query = `
[out:json][timeout:10];
(
  nwr["building"]["building:levels"](around:${rBuilding},${lat},${lng});
  nwr["building"="apartments"]["name"](around:${rBuilding},${lat},${lng});
  nwr["building"="residential"]["name"](around:${rBuilding},${lat},${lng});
  nwr["amenity"~"^(hospital|clinic|school|university|bus_station|marketplace|fuel|toilets)$"]["name"](around:${rScan},${lat},${lng});
  nwr["railway"~"^(station|halt)$"]["name"](around:${rScan},${lat},${lng});
  nwr["leisure"="park"]["name"](around:${rScan},${lat},${lng});
  nwr["shop"~"^(supermarket|mall|department_store|convenience)$"]["name"](around:${rScan},${lat},${lng});
);
out center;
`.trim();

  const res = await fetchWithTimeout(SPATIAL_CONFIG.OVERPASS_API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: `data=${encodeURIComponent(query)}`,
  });
  if (!res.ok) {
    throw new Error(`Overpass HTTP ${res.status}`);
  }
  const data = await res.json();
  const elements = Array.isArray(data?.elements) ? data.elements : [];
  const results: RawSpatialCache['rawOsm'] = [];

  for (const el of elements) {
    const elLat = el.lat ?? el.center?.lat;
    const elLng = el.lon ?? el.center?.lon;
    const tags: Record<string, string> = el.tags ?? {};
    const name = tags.name || tags['name:zh'] || '';
    if (typeof elLat !== 'number' || typeof elLng !== 'number' || !name) {
      continue;
    }

    let category: OsmPoi['category'] = 'market';
    let levels: number | undefined;

    if (tags.building) {
      category = 'building';
      const parsedLevels = Number(tags['building:levels']);
      if (Number.isFinite(parsedLevels) && parsedLevels > 0) {
        levels = parsedLevels;
      }
    } else if (tags.railway || tags.amenity === 'bus_station') {
      category = 'transit';
    } else if (tags.amenity === 'hospital' || tags.amenity === 'clinic') {
      category = 'hospital';
    } else if (tags.amenity === 'fuel' || tags.amenity === 'toilets') {
      category = 'fuel';
    } else if (tags.leisure === 'park') {
      category = 'park';
    } else if (tags.amenity === 'school' || tags.amenity === 'university') {
      category = 'school';
    } else {
      category = 'market';
    }

    results.push({
      id: `${el.type}-${el.id}`,
      name,
      category,
      lat: elLat,
      lng: elLng,
      levels,
      tags,
    });
  }

  return results;
}

function enrichSpatialItems(
  lat: number,
  lng: number,
  headingDeg: number | null,
  canUseDirectionalLock: boolean,
  raw: RawSpatialCache
): {
  wikiLandmarks: WikiLandmark[];
  hotspotPois: OsmPoi[];
  osmBuildings: OsmPoi[];
  livingFacilities: OsmPoi[];
} {
  const computeMetrics = (itemLat: number, itemLng: number) => {
    const distanceM = Math.round(haversineDistanceM(lat, lng, itemLat, itemLng));
    const bearingDeg = Math.round(calculateBearing(lat, lng, itemLat, itemLng));
    const angleDiffDeg =
      headingDeg !== null
        ? Math.round(calculateAngleDifference(headingDeg, bearingDeg))
        : 180;
    const isInSight =
      canUseDirectionalLock &&
      angleDiffDeg <= SPATIAL_CONFIG.DIRECTIONAL_HALF_ANGLE_DEG;

    return { distanceM, bearingDeg, angleDiffDeg, isInSight };
  };

  const wikiLandmarks: WikiLandmark[] = raw.rawWiki
    .map((w) => ({
      ...w,
      ...computeMetrics(w.lat, w.lng),
    }))
    .sort((a, b) => a.distanceM - b.distanceM);

  const enrichedOsm: OsmPoi[] = raw.rawOsm.map((item) => ({
    ...item,
    ...computeMetrics(item.lat, item.lng),
  }));

  const hotspotPois = enrichedOsm
    .filter((i) =>
      ['hospital', 'transit', 'school', 'market'].includes(i.category)
    )
    .sort((a, b) => a.distanceM - b.distanceM);

  const osmBuildings = enrichedOsm
    .filter((i) => i.category === 'building')
    .sort((a, b) => a.distanceM - b.distanceM);

  const livingFacilities = enrichedOsm
    .filter((i) => ['park', 'fuel', 'market'].includes(i.category))
    .sort((a, b) => a.distanceM - b.distanceM);

  return {
    wikiLandmarks,
    hotspotPois,
    osmBuildings,
    livingFacilities,
  };
}

/**
 * 取得最新 GPS 與羅盤感測器狀態，並結合 50m / 5 分鐘空間位移快取與平行圖資查詢。
 */
export async function getSpatialEnvironment(): Promise<SpatialEnvironmentData> {
  const now = Date.now();

  const [position, headingResult] = await Promise.all([
    Location.getCurrentPositionAsync({
      accuracy: Location.Accuracy.BestForNavigation,
    }),
    Location.getHeadingAsync().catch(() => null),
  ]);

  const { latitude: lat, longitude: lng, accuracy, speed } = position.coords;
  const accuracyM = accuracy !== null ? Math.round(accuracy) : null;

  let headingDeg: number | null = null;
  let compassCalibrated = false;

  if (headingResult) {
    const rawHeading =
      headingResult.trueHeading >= 0
        ? headingResult.trueHeading
        : headingResult.magHeading;
    // accuracy > 0 代表羅盤已具備有效校準精度
    if (rawHeading >= 0 && headingResult.accuracy > 0) {
      headingDeg = Math.round(rawHeading);
      compassCalibrated = true;
    }
  }

  // GPS 誤差 > 25m 或羅盤未校準時，自動降級關閉 ±40° 視線過濾
  const canUseDirectionalLock =
    accuracyM !== null &&
    accuracyM <= SPATIAL_CONFIG.GPS_ACCURACY_THRESHOLD_M &&
    compassCalibrated &&
    headingDeg !== null;

  const { rawSpeedKmh, filteredSpeedKmh } = filterSpeedKmh(
    lat,
    lng,
    accuracyM,
    speed,
    now
  );

  const sensor: SensorSnapshot = {
    lat,
    lng,
    accuracyM,
    headingDeg,
    compassCalibrated,
    canUseDirectionalLock,
    rawSpeedKmh,
    filteredSpeedKmh,
    isHighSpeed: filteredSpeedKmh > SPATIAL_CONFIG.HIGH_SPEED_THRESHOLD_KMH,
    timestamp: now,
  };

  // 檢查 50m / 5 分鐘空間位移快取
  if (
    spatialCache &&
    now - spatialCache.timestamp < SPATIAL_CONFIG.SPATIAL_CACHE_TTL_MS &&
    haversineDistanceM(lat, lng, spatialCache.lat, spatialCache.lng) <
      SPATIAL_CONFIG.SPATIAL_CACHE_DISTANCE_M
  ) {
    const recomputed = enrichSpatialItems(
      lat,
      lng,
      headingDeg,
      canUseDirectionalLock,
      spatialCache
    );
    return {
      sensor,
      address: spatialCache.address,
      ...recomputed,
      cacheHit: true,
    };
  }

  // 未命中快取，使用 Promise.allSettled 平行呼叫三大免費 API
  const [nominatimRes, wikiRes, overpassRes] = await Promise.allSettled([
    fetchNominatimAddress(lat, lng),
    fetchWikiGeoSearch(lat, lng, SPATIAL_CONFIG.NEARBY_SCAN_RADIUS_M, 10),
    fetchOverpassCompound(lat, lng),
  ]);

  const address: ReverseGeocodeInfo =
    nominatimRes.status === 'fulfilled'
      ? nominatimRes.value
      : {
          city: '',
          district: '',
          road: '',
          suburb: '',
          displayName: '定位區域',
        };

  const rawWiki = wikiRes.status === 'fulfilled' ? wikiRes.value : [];
  const rawOsm = overpassRes.status === 'fulfilled' ? overpassRes.value : [];

  const nextCache: RawSpatialCache = {
    lat,
    lng,
    timestamp: now,
    address,
    rawWiki,
    rawOsm,
  };

  // 僅在地址與 Overpass 圖資皆成功取得時才寫入快取，避免網路異常時鎖死空白結果 5 分鐘
  if (
    nominatimRes.status === 'fulfilled' &&
    overpassRes.status === 'fulfilled'
  ) {
    spatialCache = nextCache;
  }

  const enriched = enrichSpatialItems(
    lat,
    lng,
    headingDeg,
    canUseDirectionalLock,
    nextCache
  );

  return {
    sensor,
    address,
    ...enriched,
    cacheHit: false,
  };
}
