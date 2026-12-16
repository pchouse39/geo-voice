import * as Location from 'expo-location';
import { findOfflineAttractions } from './localAttractionService';
import { findOfflinePois } from './localPoiService';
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
  relativeDirection: string | null;
  summary?: string;
}

export interface OsmPoi {
  id: string;
  name: string;
  category:
    | 'culture'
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
  relativeDirection: string | null;
  tags?: Record<string, string>;
}

export type RoadClass = 'arterial' | 'local' | 'alley';

export interface ReverseGeocodeInfo {
  city: string;
  district: string;
  road: string;
  suburb: string;
  displayName: string;
  roadClass: RoadClass;
  roadTypeLabel: string;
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

export interface WeatherInfo {
  temperatureC: number | null;
  precipitationMm: number;
  isRaining: boolean;
  summary: string;
}

export interface SpatialEnvironmentData {
  sensor: SensorSnapshot;
  address: ReverseGeocodeInfo;
  weather: WeatherInfo | null;
  commercialCount: number;
  wikiLandmarks: WikiLandmark[];
  culturalPois: OsmPoi[];
  hotspotPois: OsmPoi[];
  livingFacilities: OsmPoi[];
  cacheHit: boolean;
}

interface RawSpatialCache {
  lat: number;
  lng: number;
  timestamp: number;
  address: ReverseGeocodeInfo;
  weather: WeatherInfo | null;
  commercialCount: number;
  overpassOk: boolean;
  overpassLastAttempt: number;
  rawWiki: Array<{
    pageid: number;
    title: string;
    lat: number;
    lng: number;
    summary?: string;
  }>;
  rawOsm: Array<{
    id: string;
    name: string;
    category: OsmPoi['category'];
    lat: number;
    lng: number;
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

export function getRelativeDirectionLabel(
  headingDeg: number | null,
  bearingDeg: number
): string | null {
  if (headingDeg === null) return null;
  const rel = (bearingDeg - headingDeg + 360) % 360;
  if (rel <= 45 || rel >= 315) return '正前方';
  if (rel > 45 && rel <= 135) return '右側';
  if (rel > 135 && rel < 225) return '後方';
  return '左側';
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

  const staleGap =
    speedState.lastTimestamp !== null &&
    now - speedState.lastTimestamp > 30000;

  if (accuracyValid || speedState.lastTimestamp === null) {
    speedState.lastLat = lat;
    speedState.lastLng = lng;
    speedState.lastTimestamp = now;
  }

  // 明確靜止停等（< 5 km/h）或超過 30 秒未採樣時，直接重置 EMA，避免停紅燈時殘留先前高速狀態
  if (
    (accuracyValid && rawSpeedKmh !== null && rawSpeedKmh < 5) ||
    staleGap
  ) {
    speedState.emaSpeedKmh = candidateSpeedKmh ?? 0;
  } else if (candidateSpeedKmh !== null) {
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
  timeoutMs: number = SPATIAL_CONFIG.API_TIMEOUT_MS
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
  const osmType = String(data?.type ?? '').toLowerCase();

  let roadClass: RoadClass = 'local';
  let roadTypeLabel = '一般道路';
  if (
    /[巷弄]/.test(road) ||
    ['residential', 'living_street', 'service', 'footway', 'pedestrian'].includes(
      osmType
    )
  ) {
    roadClass = 'alley';
    roadTypeLabel = '住宅巷弄';
  } else if (
    ['motorway', 'trunk', 'primary', 'secondary', 'tertiary'].includes(osmType) ||
    /[大道]/.test(road)
  ) {
    roadClass = 'arterial';
    roadTypeLabel = '主要幹道';
  }

  return {
    city,
    district,
    road,
    suburb,
    displayName: [city, district, road].filter(Boolean).join(' ') || '未知區域',
    roadClass,
    roadTypeLabel,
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

/**
 * 批次抓取最近維基百科地標條目的首段摘要（單次 HTTP 請求，2.5 秒逾時容災）。
 */
async function fetchWikiExtracts(
  pageIds: number[]
): Promise<Record<number, string>> {
  if (pageIds.length === 0) return {};
  try {
    const params = new URLSearchParams({
      action: 'query',
      prop: 'extracts',
      exintro: '1',
      explaintext: '1',
      exchars: '220',
      pageids: pageIds.slice(0, 2).join('|'),
      format: 'json',
      origin: '*',
    });
    const res = await fetchWithTimeout(
      `${SPATIAL_CONFIG.WIKI_GEOSEARCH_URL}?${params.toString()}`,
      {},
      2500
    );
    if (!res.ok) return {};
    const data = await res.json();
    const pages = data?.query?.pages;
    if (!pages || typeof pages !== 'object') return {};

    const result: Record<number, string> = {};
    for (const page of Object.values(pages) as Array<{
      pageid?: number;
      extract?: string;
    }>) {
      if (
        typeof page?.pageid === 'number' &&
        typeof page?.extract === 'string' &&
        page.extract.trim()
      ) {
        result[page.pageid] = page.extract.replace(/\s+/g, ' ').trim();
      }
    }
    return result;
  } catch {
    return {};
  }
}

async function fetchOpenMeteoWeather(
  lat: number,
  lng: number
): Promise<WeatherInfo> {
  const url = `${SPATIAL_CONFIG.OPEN_METEO_URL}?latitude=${lat}&longitude=${lng}&current=temperature_2m,precipitation,rain,weather_code&timezone=Asia%2FTaipei`;
  const res = await fetchWithTimeout(
    url,
    { headers: { Accept: 'application/json' } },
    SPATIAL_CONFIG.WEATHER_TIMEOUT_MS
  );
  if (!res.ok) {
    throw new Error(`Open-Meteo HTTP ${res.status}`);
  }
  const data = await res.json();
  const current = data?.current ?? {};
  const temp =
    typeof current.temperature_2m === 'number'
      ? Math.round(current.temperature_2m)
      : null;
  const precip =
    typeof current.precipitation === 'number'
      ? current.precipitation
      : typeof current.rain === 'number'
        ? current.rain
        : 0;
  const wmoCode =
    typeof current.weather_code === 'number' ? current.weather_code : 0;
  const isRaining = precip > 0 || wmoCode >= 51;

  const tempText = temp !== null ? `${temp}°C` : '';
  const summary = isRaining
    ? `有雨（${precip > 0 ? `${precip}mm` : '降雨中'}）${tempText ? `，氣溫 ${tempText}` : ''}`
    : `無降雨${tempText ? `，氣溫 ${tempText}` : ''}`;

  return {
    temperatureC: temp,
    precipitationMm: precip,
    isRaining,
    summary,
  };
}

async function fetchOverpassCompound(
  lat: number,
  lng: number
): Promise<{ rawOsm: RawSpatialCache['rawOsm']; commercialCount: number }> {
  const rScan = SPATIAL_CONFIG.NEARBY_SCAN_RADIUS_M;

  // 單次複合查詢：觀光古蹟/景點/廟宇、公園與生活交通補給點
  const query = `
[out:json][timeout:10];
(
  nwr["historic"]["name"](around:${rScan},${lat},${lng});
  nwr["tourism"~"^(attraction|museum|monument|memorial|viewpoint|artwork|theme_park)$"]["name"](around:${rScan},${lat},${lng});
  nwr["amenity"~"^(place_of_worship|arts_centre|theatre|hospital|clinic|school|university|bus_station|marketplace)$"]["name"](around:${rScan},${lat},${lng});
  nwr["amenity"~"^(fuel|toilets)$"](around:${rScan},${lat},${lng});
  nwr["amenity"~"^(restaurant|cafe|fast_food)$"](around:${rScan},${lat},${lng});
  nwr["railway"~"^(station|halt|subway_entrance)$"]["name"](around:${rScan},${lat},${lng});
  nwr["station"~"^(subway|light_rail)$"]["name"](around:${rScan},${lat},${lng});
  nwr["leisure"="park"]["name"](around:${rScan},${lat},${lng});
  nwr["shop"~"^(supermarket|mall|department_store)$"]["name"](around:${rScan},${lat},${lng});
  nwr["shop"="convenience"](around:${rScan},${lat},${lng});
);
out center;
`.trim();

  interface OverpassElement {
    type?: string;
    id?: number | string;
    lat?: number;
    lon?: number;
    center?: { lat?: number; lon?: number };
    tags?: Record<string, string>;
  }

  let data: { elements?: OverpassElement[] } | null = null;
  let lastError: Error | null = null;

  for (const endpoint of SPATIAL_CONFIG.OVERPASS_ENDPOINTS) {
    try {
      const res = await fetchWithTimeout(
        endpoint,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            Accept: 'application/json',
          },
          body: `data=${encodeURIComponent(query)}`,
        },
        7000
      );
      if (!res.ok) {
        lastError = new Error(`Overpass HTTP ${res.status}`);
        continue;
      }
      data = await res.json();
      break;
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }

  if (!data) {
    throw lastError ?? new Error('Overpass 節點皆無法連線');
  }
  const elements = Array.isArray(data?.elements) ? data.elements : [];
  const rawOsm: RawSpatialCache['rawOsm'] = [];
  let commercialCount = 0;

  for (const el of elements) {
    const elLat = el.lat ?? el.center?.lat;
    const elLng = el.lon ?? el.center?.lon;
    const tags: Record<string, string> = el.tags ?? {};

    if (
      tags.amenity === 'restaurant' ||
      tags.amenity === 'cafe' ||
      tags.amenity === 'fast_food'
    ) {
      commercialCount += 1;
      continue;
    }

    if (
      tags.shop === 'supermarket' ||
      tags.shop === 'mall' ||
      tags.shop === 'department_store' ||
      tags.shop === 'convenience'
    ) {
      commercialCount += 1;
    }

    const fallbackName =
      tags.amenity === 'toilets'
        ? '公廁'
        : tags.amenity === 'fuel'
          ? '加油站'
          : tags.shop === 'convenience'
            ? '便利商店'
            : '';
    const name =
      tags.name || tags['name:zh'] || tags.brand || fallbackName;
    if (typeof elLat !== 'number' || typeof elLng !== 'number' || !name) {
      continue;
    }

    let category: OsmPoi['category'] | null = null;

    // 判斷觀光文史與生活補給標籤
    if (
      tags.historic ||
      tags.tourism ||
      tags.amenity === 'place_of_worship' ||
      tags.amenity === 'arts_centre' ||
      tags.amenity === 'theatre'
    ) {
      category = 'culture';
    } else if (tags.railway || tags.station || tags.amenity === 'bus_station') {
      category = 'transit';
    } else if (tags.amenity === 'hospital' || tags.amenity === 'clinic') {
      category = 'hospital';
    } else if (tags.amenity === 'fuel' || tags.amenity === 'toilets') {
      category = 'fuel';
    } else if (tags.leisure === 'park') {
      category = 'park';
    } else if (tags.amenity === 'school' || tags.amenity === 'university') {
      category = 'school';
    } else if (
      tags.shop === 'supermarket' ||
      tags.shop === 'mall' ||
      tags.shop === 'department_store' ||
      tags.shop === 'convenience' ||
      tags.amenity === 'marketplace'
    ) {
      category = 'market';
    }

    if (!category) continue;

    rawOsm.push({
      id: `${el.type}-${el.id}`,
      name,
      category,
      lat: elLat,
      lng: elLng,
      tags,
    });
  }

  return { rawOsm, commercialCount };
}

function enrichSpatialItems(
  lat: number,
  lng: number,
  headingDeg: number | null,
  canUseDirectionalLock: boolean,
  raw: RawSpatialCache
): {
  wikiLandmarks: WikiLandmark[];
  culturalPois: OsmPoi[];
  hotspotPois: OsmPoi[];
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
    const relativeDirection = getRelativeDirectionLabel(headingDeg, bearingDeg);

    return { distanceM, bearingDeg, angleDiffDeg, isInSight, relativeDirection };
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

  const culturalPois = enrichedOsm
    .filter((i) => i.category === 'culture')
    .sort((a, b) => a.distanceM - b.distanceM);

  const hotspotPois = enrichedOsm
    .filter((i) =>
      ['hospital', 'transit', 'school', 'market'].includes(i.category)
    )
    .sort((a, b) => a.distanceM - b.distanceM);

  const livingFacilities = enrichedOsm
    .filter((i) => ['park', 'fuel', 'market'].includes(i.category))
    .sort((a, b) => a.distanceM - b.distanceM);

  return {
    wikiLandmarks,
    culturalPois,
    hotspotPois,
    livingFacilities,
  };
}

function mergePoiLists(primary: OsmPoi[], fallback: OsmPoi[]): OsmPoi[] {
  const merged = [...primary];
  for (const fb of fallback) {
    const duplicate = merged.some(
      (p) =>
        p.name === fb.name ||
        haversineDistanceM(p.lat, p.lng, fb.lat, fb.lng) < 25
    );
    if (!duplicate) {
      merged.push(fb);
    }
  }
  return merged.sort((a, b) => a.distanceM - b.distanceM);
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
    // 若先前僅 Overpass 失敗但 Nominatim 已快取，隔 60 秒後只單獨補抓 Overpass（不重打 Nominatim）
    if (
      !spatialCache.overpassOk &&
      now - spatialCache.overpassLastAttempt >= 60000
    ) {
      spatialCache.overpassLastAttempt = now;
      try {
        const retryOsm = await fetchOverpassCompound(lat, lng);
        spatialCache.rawOsm = retryOsm.rawOsm;
        spatialCache.commercialCount = retryOsm.commercialCount;
        spatialCache.overpassOk = true;
      } catch {
        // Overpass 仍異常時維持離線 POI 備援
      }
    }

    const recomputed = enrichSpatialItems(
      lat,
      lng,
      headingDeg,
      canUseDirectionalLock,
      spatialCache
    );
    const offline = findOfflinePois(
      lat,
      lng,
      headingDeg,
      canUseDirectionalLock
    );
    const offlineAttr = findOfflineAttractions(
      lat,
      lng,
      headingDeg,
      canUseDirectionalLock
    );
    const effectiveCommercialCount = spatialCache.overpassOk
      ? spatialCache.commercialCount
      : offline.livingFacilities.filter((f) => f.category === 'market').length;

    return {
      sensor,
      address: spatialCache.address,
      weather: spatialCache.weather,
      commercialCount: effectiveCommercialCount,
      wikiLandmarks: recomputed.wikiLandmarks,
      culturalPois: mergePoiLists(
        recomputed.culturalPois,
        offlineAttr.culturalPois
      ),
      hotspotPois: mergePoiLists(recomputed.hotspotPois, offline.hotspotPois),
      livingFacilities: mergePoiLists(
        mergePoiLists(recomputed.livingFacilities, offline.livingFacilities),
        offlineAttr.parkAndMarketPois
      ),
      cacheHit: true,
    };
  }

  // 未命中快取，使用 Promise.allSettled 平行呼叫免費圖資與即時天氣 API
  const [nominatimRes, wikiRes, overpassRes, weatherRes] =
    await Promise.allSettled([
      fetchNominatimAddress(lat, lng),
      fetchWikiGeoSearch(lat, lng, SPATIAL_CONFIG.NEARBY_SCAN_RADIUS_M, 10),
      fetchOverpassCompound(lat, lng),
      fetchOpenMeteoWeather(lat, lng),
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
          roadClass: 'local' as const,
          roadTypeLabel: '一般道路',
        };

  const overpassOk = overpassRes.status === 'fulfilled';
  const rawWikiBase = wikiRes.status === 'fulfilled' ? wikiRes.value : [];
  // 針對距離最近的 2 筆維基百科地標抓回首段摘要（供導遊講解真實史實，2.5 秒逾時保護）
  const sortedWikiIds = [...rawWikiBase]
    .sort(
      (a, b) =>
        haversineDistanceM(lat, lng, a.lat, a.lng) -
        haversineDistanceM(lat, lng, b.lat, b.lng)
    )
    .slice(0, 2)
    .map((w) => w.pageid);
  const wikiExtracts = await fetchWikiExtracts(sortedWikiIds);
  const rawWiki = rawWikiBase.map((w) => ({
    ...w,
    summary: wikiExtracts[w.pageid],
  }));

  const rawOsm = overpassOk ? overpassRes.value.rawOsm : [];
  const commercialCount = overpassOk ? overpassRes.value.commercialCount : 0;
  const weather = weatherRes.status === 'fulfilled' ? weatherRes.value : null;

  const nextCache: RawSpatialCache = {
    lat,
    lng,
    timestamp: now,
    address,
    weather,
    commercialCount,
    overpassOk,
    overpassLastAttempt: now,
    rawWiki,
    rawOsm,
  };

  // 只要 Nominatim 地址成功即寫入快取（避免 Overpass 異常時原地重試反覆觸發 Nominatim 限流）
  if (nominatimRes.status === 'fulfilled') {
    spatialCache = nextCache;
  }

  const enriched = enrichSpatialItems(
    lat,
    lng,
    headingDeg,
    canUseDirectionalLock,
    nextCache
  );
  const offline = findOfflinePois(lat, lng, headingDeg, canUseDirectionalLock);
  const offlineAttr = findOfflineAttractions(
    lat,
    lng,
    headingDeg,
    canUseDirectionalLock
  );
  const culturalPois = mergePoiLists(
    enriched.culturalPois,
    offlineAttr.culturalPois
  );
  const hotspotPois = mergePoiLists(enriched.hotspotPois, offline.hotspotPois);
  const livingFacilities = mergePoiLists(
    mergePoiLists(enriched.livingFacilities, offline.livingFacilities),
    offlineAttr.parkAndMarketPois
  );
  const effectiveCommercialCount =
    overpassRes.status === 'fulfilled'
      ? commercialCount
      : offline.livingFacilities.filter((f) => f.category === 'market').length;

  return {
    sensor,
    address,
    weather,
    commercialCount: effectiveCommercialCount,
    wikiLandmarks: enriched.wikiLandmarks,
    culturalPois,
    hotspotPois,
    livingFacilities,
    cacheHit: false,
  };
}
