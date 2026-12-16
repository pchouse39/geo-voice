import bundledPois from '../assets/data/pois.json';
import {
  calculateAngleDifference,
  calculateBearing,
  getRelativeDirectionLabel,
  OsmPoi,
} from './locationService';
import { haversineDistanceM } from './memoryService';
import { SPATIAL_CONFIG } from './spatialConfig';

export interface CompactPoiRecord {
  n: string; // name
  c: 'market' | 'fuel' | 'hospital' | 'transit';
  lat: number;
  lng: number;
}

let offlinePois: CompactPoiRecord[] =
  bundledPois as CompactPoiRecord[];

export function getOfflinePoiCount(): number {
  return offlinePois.length;
}

export function setOfflinePois(records: CompactPoiRecord[]): void {
  offlinePois = records;
}

/**
 * 從內建全台離線 POI 資料庫檢索 450m 內的超商、加油站、醫院與軌道站點。
 */
export function findOfflinePois(
  lat: number,
  lng: number,
  headingDeg: number | null,
  canUseDirectionalLock: boolean,
  radiusM: number = SPATIAL_CONFIG.NEARBY_SCAN_RADIUS_M
): {
  hotspotPois: OsmPoi[];
  livingFacilities: OsmPoi[];
} {
  const degMargin = 0.0055; // 約 600m 矩形預篩邊界
  const matched: OsmPoi[] = [];

  for (let i = 0; i < offlinePois.length; i++) {
    const item = offlinePois[i];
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
      id: `offline-poi-${i}`,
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

  const hotspotPois = matched.filter(
    (p) => p.category === 'hospital' || p.category === 'transit' || p.category === 'market'
  );
  const livingFacilities = matched.filter(
    (p) => p.category === 'fuel' || p.category === 'market'
  );

  return {
    hotspotPois,
    livingFacilities,
  };
}
