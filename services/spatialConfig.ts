/**
 * GeoVoice v2.0 統一空間、感測器、快取與免費 API 端點常數設定。
 */

export const SPATIAL_CONFIG = {
  // 地理圍欄（Geofencing）
  GEOFENCE_TRIGGER_RADIUS_M: 150,
  GEOFENCE_SCAN_RADIUS_M: 1500,
  GEOFENCE_MAX_LANDMARKS: 10,
  GEOFENCE_COOLDOWN_MS: 6 * 60 * 60 * 1000, // 6 小時
  GEOFENCE_TASK_NAME: 'GEOVOICE_GEOFENCE_TASK',

  // 視線鎖定與周邊掃描半徑
  COMMUNITY_LOCK_RADIUS_M: 250,
  HIGH_SPEED_COMMUNITY_RADIUS_M: 450,
  NEARBY_SCAN_RADIUS_M: 450,
  DIRECTIONAL_HALF_ANGLE_DEG: 40, // ±40° 視線扇形
  GPS_ACCURACY_THRESHOLD_M: 25, // 誤差 > 25m 自動降級關閉視線過濾

  // 速度突波濾波與高速覆寫
  HIGH_SPEED_THRESHOLD_KMH: 30, // > 30 km/h 切換為 45 字快閃播報
  MAX_PHYSICAL_SPEED_KMH: 150, // 超過物理極速視為 GPS 漂移突波
  MAX_STEP_DISPLACEMENT_SPEED_KMH: 160, // 時空位移交叉驗證上限
  SPEED_EMA_ALPHA: 0.35, // 指數移動平均平滑係數
  MIN_DISPLACEMENT_TIME_SEC: 1.5, // 計算位移速度的最小時間間隔

  // 空間位移快取（命中時免網路請求，仍重算距離與視線角）
  SPATIAL_CACHE_DISTANCE_M: 50,
  SPATIAL_CACHE_TTL_MS: 5 * 60 * 1000, // 5 分鐘

  // 故事接力與記憶管理
  MEMORY_TTL_MS: 24 * 60 * 60 * 1000, // 24 小時自動清除
  STORY_RELAY_WINDOW_MS: 2 * 60 * 60 * 1000, // 過去 2 小時
  STORY_RELAY_RADIUS_M: 200, // 半徑 200m

  // 免費開放 API 端點
  NOMINATIM_REVERSE_URL: 'https://nominatim.openstreetmap.org/reverse',
  NOMINATIM_USER_AGENT: 'GeoVoice/2.0 (contact@geovoice.app)',
  WIKI_GEOSEARCH_URL: 'https://zh.wikipedia.org/w/api.php',
  OVERPASS_API_URL: 'https://overpass-api.de/api/interpreter',
  OVERPASS_ENDPOINTS: [
    'https://overpass-api.de/api/interpreter',
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  ] as readonly string[],
  OPEN_METEO_URL: 'https://api.open-meteo.com/v1/forecast',
  API_TIMEOUT_MS: 8000,
  WEATHER_TIMEOUT_MS: 3000,

  // Gemini AI 模型設定
  GEMINI_MODEL: 'gemini-3.5-flash-lite',
  GEMINI_FALLBACK_MODELS: [
    'gemini-3.5-flash-lite',
    'gemini-3-flash-preview',
    'gemini-2.5-flash-lite',
  ] as readonly string[],
  GEMINI_API_BASE_URL: 'https://generativelanguage.googleapis.com/v1beta/models',

  // 社區資料庫 jsDelivr CDN 熱更新端點（可透過環境變數覆寫）
  COMMUNITY_CDN_BASE_URL:
    process.env.EXPO_PUBLIC_COMMUNITY_CDN_URL ||
    'https://cdn.jsdelivr.net/gh/pchouse39/geo-voice@main/assets/data',

  // Deep Link 與通知常數
  APP_SCHEME: 'geovoice',
  NARRATE_DEEP_LINK: 'geovoice://narrate',
  NOTIFICATION_CATEGORY_ID: 'GEOVOICE_LANDMARK_ALERT',
  NOTIFICATION_ACTION_PLAY_NOW: 'PLAY_NOW',
  ANDROID_NOTIFICATION_CHANNEL_ID: 'geovoice-geofence',
} as const;

export type ExploreMode = 'unified';
export type StoryLayer = 1 | 2 | 3;
