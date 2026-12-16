import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import * as Notifications from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';
import { Platform } from 'react-native';
import { findOfflineAttractions } from './localAttractionService';
import { findOfflinePois } from './localPoiService';
import { fetchWikiGeoSearch } from './locationService';
import { SPATIAL_CONFIG } from './spatialConfig';

const GEOFENCE_COOLDOWN_KEY = '@geovoice/geofence_cooldown_v2';
const GEOFENCE_LANDMARKS_KEY = '@geovoice/geofence_landmarks_v2';

interface GeofenceTaskData {
  eventType: Location.GeofencingEventType;
  region: Location.LocationRegion;
}

type LandmarkMetaMap = Record<string, { title: string; lat: number; lng: number }>;
type CooldownMap = Record<string, number>;

// 全域通知前景處理器
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

/**
 * 註冊背景地理圍欄任務（必須在模組頂層定義）。
 */
if (!TaskManager.isTaskDefined(SPATIAL_CONFIG.GEOFENCE_TASK_NAME)) {
  TaskManager.defineTask<GeofenceTaskData>(
    SPATIAL_CONFIG.GEOFENCE_TASK_NAME,
    async ({ data, error }) => {
      if (error || !data) return;
      if (data.eventType !== Location.GeofencingEventType.Enter) return;

      const regionId = data.region.identifier;
      if (!regionId) return;

      try {
        const now = Date.now();
        const [rawCooldown, rawMeta] = await Promise.all([
          AsyncStorage.getItem(GEOFENCE_COOLDOWN_KEY),
          AsyncStorage.getItem(GEOFENCE_LANDMARKS_KEY),
        ]);

        const cooldowns: CooldownMap = rawCooldown ? JSON.parse(rawCooldown) : {};
        const lastSentAt = cooldowns[regionId] ?? 0;

        // 6 小時內已推播過則跳過
        if (now - lastSentAt < SPATIAL_CONFIG.GEOFENCE_COOLDOWN_MS) {
          return;
        }

        const metaMap: LandmarkMetaMap = rawMeta ? JSON.parse(rawMeta) : {};
        const landmarkTitle = metaMap[regionId]?.title || '附近特色地標';

        // 清理過期冷卻紀錄並寫入本次推播時間
        const nextCooldowns: CooldownMap = {};
        for (const [key, ts] of Object.entries(cooldowns)) {
          if (now - ts < SPATIAL_CONFIG.GEOFENCE_COOLDOWN_MS) {
            nextCooldowns[key] = ts;
          }
        }
        nextCooldowns[regionId] = now;
        await AsyncStorage.setItem(
          GEOFENCE_COOLDOWN_KEY,
          JSON.stringify(nextCooldowns)
        );

        await Notifications.scheduleNotificationAsync({
          content: {
            title: `區域導覽提醒：${landmarkTitle}`,
            body: `您已接近「${landmarkTitle}」（150m 內），點擊立即收聽在地導覽。`,
            sound: true,
            priority: Notifications.AndroidNotificationPriority.MAX,
            categoryIdentifier: SPATIAL_CONFIG.NOTIFICATION_CATEGORY_ID,
            data: {
              url: SPATIAL_CONFIG.NARRATE_DEEP_LINK,
              landmarkTitle,
              regionId,
            },
          },
          trigger: null,
        });
      } catch (err) {
        console.warn('[GeofenceTask] 處理圍欄進入事件失敗:', err);
      }
    }
  );
}

/**
 * 初始化通知頻道與「▶️ 立即收聽」互動按鈕。
 */
export async function setupGeofenceNotifications(): Promise<boolean> {
  const { status: existingStatus } = await Notifications.getPermissionsAsync();
  let finalStatus = existingStatus;
  if (existingStatus !== 'granted') {
    const { status } = await Notifications.requestPermissionsAsync();
    finalStatus = status;
  }
  if (finalStatus !== 'granted') {
    return false;
  }

  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync(
      SPATIAL_CONFIG.ANDROID_NOTIFICATION_CHANNEL_ID,
      {
        name: 'GeoVoice 地標導覽通知',
        importance: Notifications.AndroidImportance.MAX,
        vibrationPattern: [0, 200, 100, 200],
        enableLights: true,
      }
    );
  }

  await Notifications.setNotificationCategoryAsync(
    SPATIAL_CONFIG.NOTIFICATION_CATEGORY_ID,
    [
      {
        identifier: SPATIAL_CONFIG.NOTIFICATION_ACTION_PLAY_NOW,
        buttonTitle: '▶️ 立即收聽',
        options: {
          opensAppToForeground: true,
        },
      },
    ]
  );

  return true;
}

/**
 * 每次位置更新時，從中文維基百科 GeoSearch 抓取 1.5km 內前 10 大地標並註冊 150m 地理圍欄。
 */
export async function syncGeofencesForPosition(
  lat: number,
  lng: number
): Promise<number> {
  try {
    const fg = await Location.getForegroundPermissionsAsync();
    const bg = await Location.getBackgroundPermissionsAsync();
    if (fg.status !== 'granted' || bg.status !== 'granted') {
      return 0;
    }

    // 優先註冊 1.5km 內的離線觀光文化景點與軌道車站，不足 10 個再以維基百科地標補齊
    const offlineCultural = findOfflineAttractions(
      lat,
      lng,
      null,
      false,
      SPATIAL_CONFIG.GEOFENCE_SCAN_RADIUS_M
    ).culturalPois;
    const offlineTransit = findOfflinePois(
      lat,
      lng,
      null,
      false,
      SPATIAL_CONFIG.GEOFENCE_SCAN_RADIUS_M
    ).hotspotPois.filter((p) => p.category === 'transit');

    const combinedPrioritized = [...offlineCultural, ...offlineTransit];
    const regions: Location.LocationRegion[] = [];
    const metaMap: LandmarkMetaMap = {};
    const addedNames = new Set<string>();

    for (const hp of combinedPrioritized) {
      if (regions.length >= SPATIAL_CONFIG.GEOFENCE_MAX_LANDMARKS) break;
      if (addedNames.has(hp.name)) continue;
      addedNames.add(hp.name);
      const identifier = hp.id;
      metaMap[identifier] = { title: hp.name, lat: hp.lat, lng: hp.lng };
      regions.push({
        identifier,
        latitude: hp.lat,
        longitude: hp.lng,
        radius: SPATIAL_CONFIG.GEOFENCE_TRIGGER_RADIUS_M,
        notifyOnEnter: true,
        notifyOnExit: false,
      });
    }

    if (regions.length < SPATIAL_CONFIG.GEOFENCE_MAX_LANDMARKS) {
      const landmarks = await fetchWikiGeoSearch(
        lat,
        lng,
        SPATIAL_CONFIG.GEOFENCE_SCAN_RADIUS_M,
        SPATIAL_CONFIG.GEOFENCE_MAX_LANDMARKS
      );
      for (const lm of landmarks) {
        if (regions.length >= SPATIAL_CONFIG.GEOFENCE_MAX_LANDMARKS) break;
        if (addedNames.has(lm.title)) continue;
        addedNames.add(lm.title);
        const identifier = `wiki-${lm.pageid}`;
        metaMap[identifier] = { title: lm.title, lat: lm.lat, lng: lm.lng };
        regions.push({
          identifier,
          latitude: lm.lat,
          longitude: lm.lng,
          radius: SPATIAL_CONFIG.GEOFENCE_TRIGGER_RADIUS_M,
          notifyOnEnter: true,
          notifyOnExit: false,
        });
      }
    }

    if (regions.length === 0) return 0;

    await AsyncStorage.setItem(GEOFENCE_LANDMARKS_KEY, JSON.stringify(metaMap));
    await Location.startGeofencingAsync(
      SPATIAL_CONFIG.GEOFENCE_TASK_NAME,
      regions
    );

    return regions.length;
  } catch (err) {
    console.warn('[GeofenceService] 註冊地理圍欄失敗:', err);
    return 0;
  }
}

function isNarrateNotificationResponse(
  response: Notifications.NotificationResponse | null | undefined
): boolean {
  if (!response) return false;
  const actionId = response.actionIdentifier;
  const url = response.notification.request.content.data?.url;
  return (
    actionId === SPATIAL_CONFIG.NOTIFICATION_ACTION_PLAY_NOW ||
    actionId === Notifications.DEFAULT_ACTION_IDENTIFIER ||
    url === SPATIAL_CONFIG.NARRATE_DEEP_LINK
  );
}

/**
 * 冷啟動檢查是否由地理圍欄通知點擊或「立即收聽」按鈕喚醒。
 */
export async function checkInitialNotificationTrigger(): Promise<boolean> {
  try {
    const lastResponse = await Notifications.getLastNotificationResponseAsync();
    return isNarrateNotificationResponse(lastResponse);
  } catch {
    return false;
  }
}

/**
 * 監聽通知點擊或「▶️ 立即收聽」按鈕事件，觸發語音導覽回呼。
 */
export function subscribeGeofenceNotificationTrigger(
  onTriggerNarrate: () => void
): () => void {
  const subscription = Notifications.addNotificationResponseReceivedListener(
    (response) => {
      if (isNarrateNotificationResponse(response)) {
        onTriggerNarrate();
      }
    }
  );

  return () => subscription.remove();
}
