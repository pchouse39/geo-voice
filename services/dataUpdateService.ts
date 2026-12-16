import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import bundledDataVersion from '../assets/data/data_version.json';
import {
  CompactAttractionRecord,
  setOfflineAttractions,
} from './localAttractionService';
import { CompactPoiRecord, setOfflinePois } from './localPoiService';
import { SPATIAL_CONFIG } from './spatialConfig';

const STORAGE_VERSION_KEY = '@geovoice/data_version_v1';
const STORAGE_ATTR_PREFIX = '@geovoice/attractions_chunk_v1_';
const STORAGE_POI_PREFIX = '@geovoice/pois_chunk_v1_';
const STORAGE_ATTR_COUNT_KEY = '@geovoice/attractions_chunks_count_v1';
const STORAGE_POI_COUNT_KEY = '@geovoice/pois_chunks_count_v1';
const CHUNK_SIZE_CHARS = 512 * 1024; // 512 KB，避開 Android SQLite 2 MB CursorWindow 上限

export interface DataVersionInfo {
  version: string;
  updatedAt: string;
  attractionsCount: number;
  poisCount: number;
}

export type DataUpdatePhase =
  | 'idle'
  | 'checking'
  | 'downloading'
  | 'updated'
  | 'up_to_date'
  | 'error';

export interface DataUpdateStatus {
  phase: DataUpdatePhase;
  message: string;
  versionInfo: DataVersionInfo;
}

let currentVersionInfo: DataVersionInfo = bundledDataVersion as DataVersionInfo;
let storeInitialized = false;

export function getCurrentDataVersion(): DataVersionInfo {
  return currentVersionInfo;
}

export function compareDataVersions(a: string, b: string): number {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va !== vb) return va > vb ? 1 : -1;
  }
  return 0;
}

async function fetchWithTimeout(
  url: string,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function writeChunkedJson(
  prefix: string,
  countKey: string,
  data: unknown
): Promise<void> {
  const raw = JSON.stringify(data);
  const totalChunks = Math.ceil(raw.length / CHUNK_SIZE_CHARS);
  const pairs: Array<[string, string]> = [[countKey, String(totalChunks)]];
  for (let i = 0; i < totalChunks; i++) {
    pairs.push([
      `${prefix}${i}`,
      raw.slice(i * CHUNK_SIZE_CHARS, (i + 1) * CHUNK_SIZE_CHARS),
    ]);
  }
  await AsyncStorage.multiSet(pairs);
}

async function readChunkedJson<T>(
  prefix: string,
  countKey: string
): Promise<T | null> {
  const rawCount = await AsyncStorage.getItem(countKey);
  const totalChunks = rawCount ? parseInt(rawCount, 10) : 0;
  if (!Number.isFinite(totalChunks) || totalChunks <= 0) return null;

  const keys = Array.from({ length: totalChunks }, (_, i) => `${prefix}${i}`);
  const entries = await AsyncStorage.multiGet(keys);
  if (entries.some(([, val]) => val === null)) return null;

  const raw = entries.map(([, val]) => val ?? '').join('');
  return JSON.parse(raw) as T;
}

async function notifyDatabaseUpdate(
  title: string,
  body: string
): Promise<void> {
  try {
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync(
        SPATIAL_CONFIG.ANDROID_UPDATE_CHANNEL_ID,
        {
          name: '離線資料庫更新通知',
          importance: Notifications.AndroidImportance.DEFAULT,
        }
      );
    }
    await Notifications.scheduleNotificationAsync({
      content: {
        title,
        body,
        sound: false,
      },
      trigger: null,
    });
  } catch {
    // 忽略未授權通知或非原生測試環境例外
  }
}

/**
 * App 啟動時載入已熱更新之離線景點與補給資料庫（若版本較內建包新）。
 */
export async function initOfflineDataStore(): Promise<DataVersionInfo> {
  if (storeInitialized) return currentVersionInfo;
  storeInitialized = true;

  try {
    const rawVer = await AsyncStorage.getItem(STORAGE_VERSION_KEY);
    if (!rawVer) return currentVersionInfo;

    const cachedVer = JSON.parse(rawVer) as DataVersionInfo;
    if (
      compareDataVersions(cachedVer.version, currentVersionInfo.version) > 0
    ) {
      const [cachedAttr, cachedPoi] = await Promise.all([
        readChunkedJson<CompactAttractionRecord[]>(
          STORAGE_ATTR_PREFIX,
          STORAGE_ATTR_COUNT_KEY
        ),
        readChunkedJson<CompactPoiRecord[]>(
          STORAGE_POI_PREFIX,
          STORAGE_POI_COUNT_KEY
        ),
      ]);
      if (Array.isArray(cachedAttr) && cachedAttr.length > 0) {
        setOfflineAttractions(cachedAttr);
      }
      if (Array.isArray(cachedPoi) && cachedPoi.length > 0) {
        setOfflinePois(cachedPoi);
      }
      currentVersionInfo = cachedVer;
    }
  } catch {
    // 退回內建打包 JSON，不影響主流程
  }

  return currentVersionInfo;
}

/**
 * 檢查遠端圖資版本並進行背景或手動熱更新，同步回報狀態與發送通知。
 */
export async function checkAndSyncOfflineDatabases(options?: {
  onStatus?: (status: DataUpdateStatus) => void;
  notifyOnUpdate?: boolean;
  notifyOnUpToDate?: boolean;
}): Promise<DataUpdateStatus> {
  await initOfflineDataStore();

  const onStatus = options?.onStatus;
  const notifyOnUpdate = options?.notifyOnUpdate ?? true;
  const notifyOnUpToDate = options?.notifyOnUpToDate ?? false;
  const baseUrl = SPATIAL_CONFIG.DATA_CDN_BASE_URL.replace(/\/$/, '');

  const emit = (phase: DataUpdatePhase, message: string): DataUpdateStatus => {
    const status: DataUpdateStatus = {
      phase,
      message,
      versionInfo: currentVersionInfo,
    };
    onStatus?.(status);
    return status;
  };

  emit('checking', '檢查圖資更新中...');

  try {
    const verRes = await fetchWithTimeout(
      `${baseUrl}/data_version.json`,
      10000
    );
    if (!verRes.ok) {
      throw new Error(`HTTP ${verRes.status}`);
    }
    const remoteVer = (await verRes.json()) as DataVersionInfo;
    if (!remoteVer?.version) {
      throw new Error('遠端版本格式無效');
    }

    if (
      compareDataVersions(remoteVer.version, currentVersionInfo.version) <= 0
    ) {
      const upToDateStatus = emit(
        'up_to_date',
        `離線資料庫已是最新 v${currentVersionInfo.version}`
      );
      if (notifyOnUpToDate) {
        await notifyDatabaseUpdate(
          'GeoVoice 圖資檢查完成',
          `目前已是最新離線資料庫 v${currentVersionInfo.version}`
        );
      }
      return upToDateStatus;
    }

    emit('downloading', `發現新版 v${remoteVer.version}，下載圖資中...`);

    const [attrRes, poiRes] = await Promise.all([
      fetchWithTimeout(`${baseUrl}/attractions.json`, 30000),
      fetchWithTimeout(`${baseUrl}/pois.json`, 30000),
    ]);
    if (!attrRes.ok || !poiRes.ok) {
      throw new Error(
        `下載失敗 (${attrRes.status}/${poiRes.status})`
      );
    }

    const [remoteAttr, remotePoi] = (await Promise.all([
      attrRes.json(),
      poiRes.json(),
    ])) as [CompactAttractionRecord[], CompactPoiRecord[]];

    if (
      !Array.isArray(remoteAttr) ||
      remoteAttr.length === 0 ||
      !Array.isArray(remotePoi) ||
      remotePoi.length === 0
    ) {
      throw new Error('遠端圖資內容空白');
    }

    await Promise.all([
      writeChunkedJson(STORAGE_ATTR_PREFIX, STORAGE_ATTR_COUNT_KEY, remoteAttr),
      writeChunkedJson(STORAGE_POI_PREFIX, STORAGE_POI_COUNT_KEY, remotePoi),
      AsyncStorage.setItem(STORAGE_VERSION_KEY, JSON.stringify(remoteVer)),
    ]);

    setOfflineAttractions(remoteAttr);
    setOfflinePois(remotePoi);
    currentVersionInfo = {
      ...remoteVer,
      attractionsCount: remoteAttr.length,
      poisCount: remotePoi.length,
    };

    const updatedMsg = `圖資已更新至 v${currentVersionInfo.version}（景點 ${currentVersionInfo.attractionsCount} 筆、補給 ${currentVersionInfo.poisCount} 筆）`;
    const updatedStatus = emit('updated', updatedMsg);

    if (notifyOnUpdate) {
      await notifyDatabaseUpdate('GeoVoice 離線資料庫已更新', updatedMsg);
    }

    return updatedStatus;
  } catch (err) {
    const reason = err instanceof Error ? err.message : '網路異常';
    return emit(
      'error',
      `圖資更新檢查失敗（${reason}），維持 v${currentVersionInfo.version}`
    );
  }
}
