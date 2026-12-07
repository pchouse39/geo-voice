import AsyncStorage from '@react-native-async-storage/async-storage';
import bundledCommunities from '../assets/data/communities.json';
import bundledVersion from '../assets/data/version.json';
import {
  calculateAngleDifference,
  calculateBearing,
  getRelativeDirectionLabel,
  OsmPoi,
} from './locationService';
import { haversineDistanceM } from './memoryService';
import { SPATIAL_CONFIG } from './spatialConfig';

const STORAGE_COMMUNITIES_KEY = '@geovoice/communities_records_v2';
const STORAGE_VERSION_KEY = '@geovoice/communities_version_v2';

export interface CommunityRecord {
  id: string;
  name: string;
  district: string;
  road: string;
  lat: number;
  lng: number;
  floors: number | null;
  builtYear: number | null;
}

export interface CommunityVersionInfo {
  version: string;
  updatedAt: string;
  count: number;
}

export interface MatchedCommunity {
  id: string;
  name: string;
  district: string;
  road: string;
  floors: number | null;
  builtYear: number | null;
  ageYears: number | null;
  distanceM: number;
  bearingDeg: number;
  angleDiffDeg: number;
  isInSight: boolean;
  relativeDirection: string | null;
  source: 'gov_lvr' | 'osm';
}

export interface CommunityClusterResult {
  communities: MatchedCommunity[];
  totalCount: number;
  highRiseCount: number;
  maxFloors: number | null;
  radiusM: number;
}

let memoryCommunities: CommunityRecord[] =
  bundledCommunities as CommunityRecord[];
let memoryVersion: CommunityVersionInfo =
  bundledVersion as CommunityVersionInfo;
let initialized = false;

/**
 * 逐段以數值比較版本字串（例如 2026.12.05.10 > 2026.12.05.2）。
 */
function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va !== vb) return va > vb ? 1 : -1;
  }
  return 0;
}

/**
 * 從 AsyncStorage 載入已快取的建案資料至記憶體，若無則維持內建資料庫。
 */
export async function initCommunityStore(): Promise<CommunityVersionInfo> {
  if (initialized) return memoryVersion;
  try {
    const [rawVersion, rawData] = await Promise.all([
      AsyncStorage.getItem(STORAGE_VERSION_KEY),
      AsyncStorage.getItem(STORAGE_COMMUNITIES_KEY),
    ]);

    if (rawVersion && rawData) {
      const parsedVer: CommunityVersionInfo = JSON.parse(rawVersion);
      const parsedData: CommunityRecord[] = JSON.parse(rawData);
      if (
        Array.isArray(parsedData) &&
        parsedData.length > 0 &&
        compareVersions(parsedVer.version, memoryVersion.version) >= 0
      ) {
        memoryVersion = parsedVer;
        memoryCommunities = parsedData;
      }
    }
  } catch {
    // 忽略讀取失敗，安全退回內建 assets/data/communities.json
  }
  initialized = true;
  return memoryVersion;
}

export function getCommunityVersionInfo(): CommunityVersionInfo {
  return memoryVersion;
}

/**
 * 透過 jsDelivr CDN 檢查 version.json 並進行靜默熱更新。
 */
export async function syncCommunityDatabase(): Promise<{
  updated: boolean;
  versionInfo: CommunityVersionInfo;
}> {
  await initCommunityStore();
  const baseUrl = SPATIAL_CONFIG.COMMUNITY_CDN_BASE_URL.replace(/\/$/, '');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SPATIAL_CONFIG.API_TIMEOUT_MS);

  try {
    const verRes = await fetch(`${baseUrl}/version.json`, {
      signal: controller.signal,
      headers: { 'Cache-Control': 'no-cache' },
    });
    if (!verRes.ok) {
      return { updated: false, versionInfo: memoryVersion };
    }

    const remoteVer: CommunityVersionInfo = await verRes.json();
    if (
      !remoteVer?.version ||
      compareVersions(remoteVer.version, memoryVersion.version) <= 0
    ) {
      return { updated: false, versionInfo: memoryVersion };
    }

    const dataRes = await fetch(`${baseUrl}/communities.json`, {
      signal: controller.signal,
    });
    if (!dataRes.ok) {
      return { updated: false, versionInfo: memoryVersion };
    }

    const remoteData: CommunityRecord[] = await dataRes.json();
    if (!Array.isArray(remoteData) || remoteData.length === 0) {
      return { updated: false, versionInfo: memoryVersion };
    }

    memoryCommunities = remoteData;
    memoryVersion = {
      version: remoteVer.version,
      updatedAt: remoteVer.updatedAt || new Date().toISOString(),
      count: remoteData.length,
    };

    await Promise.all([
      AsyncStorage.setItem(
        STORAGE_COMMUNITIES_KEY,
        JSON.stringify(memoryCommunities)
      ),
      AsyncStorage.setItem(STORAGE_VERSION_KEY, JSON.stringify(memoryVersion)),
    ]);

    return { updated: true, versionInfo: memoryVersion };
  } catch {
    return { updated: false, versionInfo: memoryVersion };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 在記憶體中以 Haversine 與視線角（遵循 canUseDirectionalLock）進行 250m 內建案比對，並與 OSM 建築合併。
 */
function scanCommunitiesInRadius(
  lat: number,
  lng: number,
  headingDeg: number | null,
  canUseDirectionalLock: boolean,
  osmBuildings: OsmPoi[],
  radiusM: number
): CommunityClusterResult {
  const currentYear = new Date().getFullYear();
  const degMargin = radiusM > 500 ? 0.009 : radiusM > 300 ? 0.006 : 0.004;

  const govMatches: MatchedCommunity[] = [];
  for (const item of memoryCommunities) {
    // 經緯度矩形預篩，免除遠距資料之三角函數運算
    if (
      Math.abs(item.lat - lat) > degMargin ||
      Math.abs(item.lng - lng) > degMargin
    ) {
      continue;
    }
    const distanceM = Math.round(haversineDistanceM(lat, lng, item.lat, item.lng));
    if (distanceM > radiusM) continue;

    const bearingDeg = Math.round(calculateBearing(lat, lng, item.lat, item.lng));
    const angleDiffDeg =
      headingDeg !== null
        ? Math.round(calculateAngleDifference(headingDeg, bearingDeg))
        : 180;
    const isInSight =
      canUseDirectionalLock &&
      angleDiffDeg <= SPATIAL_CONFIG.DIRECTIONAL_HALF_ANGLE_DEG;

    govMatches.push({
      id: item.id,
      name: item.name,
      district: item.district,
      road: item.road,
      floors: item.floors,
      builtYear: item.builtYear,
      ageYears:
        item.builtYear !== null && item.builtYear <= currentYear
          ? currentYear - item.builtYear
          : null,
      distanceM,
      bearingDeg,
      angleDiffDeg,
      isInSight,
      relativeDirection: getRelativeDirectionLabel(headingDeg, bearingDeg),
      source: 'gov_lvr',
    });
  }

  // 合併 OSM 建築，排除與政府實價登錄資料重複的名稱
  const govNameSet = new Set(govMatches.map((g) => g.name.trim()));
  const osmMatches: MatchedCommunity[] = osmBuildings
    .filter(
      (b) => b.distanceM <= radiusM && !govNameSet.has(b.name.trim())
    )
    .map((b) => ({
      id: b.id,
      name: b.name,
      district: '',
      road: '',
      floors: b.levels ?? null,
      builtYear: null,
      ageYears: null,
      distanceM: b.distanceM,
      bearingDeg: b.bearingDeg,
      angleDiffDeg: b.angleDiffDeg,
      isInSight: b.isInSight,
      relativeDirection: getRelativeDirectionLabel(headingDeg, b.bearingDeg),
      source: 'osm',
    }));

  const sorted = [...govMatches, ...osmMatches].sort((a, b) => {
    if (a.source !== b.source && Math.abs(a.distanceM - b.distanceM) < 35) {
      return a.source === 'gov_lvr' ? -1 : 1;
    }
    return a.distanceM - b.distanceM;
  });

  // 依社區名稱去重（避免跨縣市邊界重複收錄同一建案）
  const seenNames = new Set<string>();
  const merged: MatchedCommunity[] = [];
  for (const c of sorted) {
    const key = c.name.trim();
    if (seenNames.has(key)) continue;
    seenNames.add(key);
    merged.push(c);
  }

  let highRiseCount = 0;
  let maxFloors: number | null = null;
  for (const c of merged) {
    if (c.floors !== null) {
      if (c.floors >= 12) highRiseCount += 1;
      if (maxFloors === null || c.floors > maxFloors) {
        maxFloors = c.floors;
      }
    }
  }

  return {
    communities: merged,
    totalCount: merged.length,
    highRiseCount,
    maxFloors,
    radiusM,
  };
}

/**
 * 在記憶體中以 Haversine 進行建案比對並與 OSM 建築合併；若 250m 無資料自動擴展至 450m / 800m。
 */
export async function findNearbyCommunities(
  lat: number,
  lng: number,
  headingDeg: number | null,
  canUseDirectionalLock: boolean,
  osmBuildings: OsmPoi[],
  radiusM: number = SPATIAL_CONFIG.COMMUNITY_LOCK_RADIUS_M
): Promise<CommunityClusterResult> {
  await initCommunityStore();

  let result = scanCommunitiesInRadius(
    lat,
    lng,
    headingDeg,
    canUseDirectionalLock,
    osmBuildings,
    radiusM
  );

  if (result.totalCount === 0 && radiusM < SPATIAL_CONFIG.NEARBY_SCAN_RADIUS_M) {
    result = scanCommunitiesInRadius(
      lat,
      lng,
      headingDeg,
      canUseDirectionalLock,
      osmBuildings,
      SPATIAL_CONFIG.NEARBY_SCAN_RADIUS_M
    );
  }

  if (result.totalCount === 0) {
    result = scanCommunitiesInRadius(
      lat,
      lng,
      headingDeg,
      canUseDirectionalLock,
      osmBuildings,
      800
    );
  }

  return result;
}
