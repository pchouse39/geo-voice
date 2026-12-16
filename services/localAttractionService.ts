import bundledAttractions from '../assets/data/attractions.json';
import {
  calculateAngleDifference,
  calculateBearing,
  getRelativeDirectionLabel,
  OsmPoi,
} from './locationService';
import { haversineDistanceM } from './memoryService';
import { SPATIAL_CONFIG } from './spatialConfig';

export interface CompactAttractionRecord {
  n: string; // name
  c: 'culture' | 'park' | 'market';
  lat: number;
  lng: number;
}

let offlineAttractions: CompactAttractionRecord[] =
  bundledAttractions as CompactAttractionRecord[];

export function getOfflineAttractionCount(): number {
  return offlineAttractions.length;
}

export function setOfflineAttractions(records: CompactAttractionRecord[]): void {
  offlineAttractions = records;
}

/**
 * 從內建全台離線景點資料庫檢索指定半徑內的古蹟、景點、廟宇、公園與傳統市場。
 */
export function findOfflineAttractions(
  lat: number,
  lng: number,
  headingDeg: number | null,
  canUseDirectionalLock: boolean,
  radiusM: number = SPATIAL_CONFIG.NEARBY_SCAN_RADIUS_M
): {
  culturalPois: OsmPoi[];
  parkAndMarketPois: OsmPoi[];
} {
  const degMargin = radiusM > 800 ? 0.016 : 0.0055;
  const matched: OsmPoi[] = [];

  for (let i = 0; i < offlineAttractions.length; i++) {
    const item = offlineAttractions[i];
    if (
      Math.abs(item.lat - lat) > degMargin ||
      Math.abs(item.lng - lng) > degMargin
    ) {
      continue;
    }

    const distanceM = Math.round(
      haversineDistanceM(lat, lng, item.lat, item.lng)
    );
    if (distanceM > radiusM) continue;

    const bearingDeg = Math.round(
      calculateBearing(lat, lng, item.lat, item.lng)
    );
    const angleDiffDeg =
      headingDeg !== null
        ? Math.round(calculateAngleDifference(headingDeg, bearingDeg))
        : 180;
    const isInSight =
      canUseDirectionalLock &&
      angleDiffDeg <= SPATIAL_CONFIG.DIRECTIONAL_HALF_ANGLE_DEG;

    matched.push({
      id: `offline-attr-${i}`,
      name: item.n,
      category: item.c,
      lat: item.lat,
      lng: item.lng,
      distanceM,
      bearingDeg,
      angleDiffDeg,
      isInSight,
      relativeDirection: getRelativeDirectionLabel(headingDeg, bearingDeg),
    });
  }

  matched.sort((a, b) => a.distanceM - b.distanceM);

  return {
    culturalPois: matched.filter((a) => a.category === 'culture'),
    parkAndMarketPois: matched.filter(
      (a) => a.category === 'park' || a.category === 'market'
    ),
  };
}
