import AsyncStorage from '@react-native-async-storage/async-storage';
import { ExploreMode, SPATIAL_CONFIG, StoryLayer } from './spatialConfig';

const MEMORY_STORAGE_KEY = '@geovoice/narration_memory_v2';

export interface NarrationRecord {
  id: string;
  timestamp: number;
  lat: number;
  lng: number;
  mode: ExploreMode;
  storyLayer: StoryLayer;
  district: string;
  landmarks: string[];
  script: string;
}

export interface MemoryContext {
  storyLayer: StoryLayer;
  pressCountInZone: number;
  spokenLandmarks: string[];
  recentScripts: string[];
}

export function haversineDistanceM(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * 讀取並自動清除超過 24 小時的解說紀錄。
 */
async function loadValidRecords(): Promise<NarrationRecord[]> {
  try {
    const raw = await AsyncStorage.getItem(MEMORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed: NarrationRecord[] = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    const now = Date.now();
    const valid = parsed.filter(
      (item) => now - item.timestamp <= SPATIAL_CONFIG.MEMORY_TTL_MS
    );

    if (valid.length !== parsed.length) {
      await AsyncStorage.setItem(MEMORY_STORAGE_KEY, JSON.stringify(valid));
    }
    return valid;
  } catch {
    return [];
  }
}

/**
 * 根據過去 2 小時、半徑 200m 內的按壓紀錄，計算故事接力層級與已講過地標。
 */
export async function getMemoryContext(
  lat: number,
  lng: number,
  mode: ExploreMode
): Promise<MemoryContext> {
  const records = await loadValidRecords();
  const now = Date.now();

  const zoneRecords = records.filter((rec) => {
    const withinWindow =
      now - rec.timestamp <= SPATIAL_CONFIG.STORY_RELAY_WINDOW_MS;
    const withinRadius =
      haversineDistanceM(lat, lng, rec.lat, rec.lng) <=
      SPATIAL_CONFIG.STORY_RELAY_RADIUS_M;
    return withinWindow && withinRadius && rec.mode === mode;
  });

  const pressCountInZone = zoneRecords.length;
  const nextPress = pressCountInZone + 1;
  const storyLayer: StoryLayer = nextPress >= 3 ? 3 : (nextPress as StoryLayer);

  const spokenSet = new Set<string>();
  for (const rec of zoneRecords) {
    for (const lm of rec.landmarks) {
      if (lm.trim()) spokenSet.add(lm.trim());
    }
  }

  return {
    storyLayer,
    pressCountInZone,
    spokenLandmarks: Array.from(spokenSet),
    recentScripts: zoneRecords.slice(-2).map((r) => r.script),
  };
}

/**
 * 寫入新的解說紀錄並自動清理過期資料。
 */
export async function saveNarrationRecord(
  record: Omit<NarrationRecord, 'id' | 'timestamp'>
): Promise<void> {
  const valid = await loadValidRecords();
  const newEntry: NarrationRecord = {
    ...record,
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    timestamp: Date.now(),
  };
  valid.push(newEntry);
  await AsyncStorage.setItem(MEMORY_STORAGE_KEY, JSON.stringify(valid));
}

/**
 * 重置所有解說記憶。
 */
export async function clearAllMemory(): Promise<void> {
  await AsyncStorage.removeItem(MEMORY_STORAGE_KEY);
}
