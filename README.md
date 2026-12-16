# GeoVoice（全台區域導遊版）

100% 免費開放圖資、全台離線雙軌資料庫與自動熱更新的極簡區域導遊與街區探索 App，基於 Expo SDK 58（React Native 0.88 + TypeScript）建構，聚焦於**文化景點**與**生活補給**導覽體驗。

## 核心功能

1. **極簡收斂介面與啟動整合**（[App.tsx](App.tsx)）：
   - 頂部直接配置主啟動按鍵，探索完成後將所在區域名稱直接整合於按鍵標題，最大化內容閱讀空間。
   - **預設靜音閱讀，按需啟動語音**：點擊啟動按鍵後僅產出結構化文字卡，需要收聽時再點擊卡片內「語音導覽」按鍵（或透過背景圍欄「立即收聽」通知喚醒朗讀）。
   - 跟隨系統深淺主題（[app.json](app.json) 已設為 `automatic`）與系統文字大小設定，並以 Android `includeFontPadding: false`、`textBreakStrategy="simple"` 與 `React.memo` 最佳化多行文字排版速度；底部僅保留極簡版本號，點擊即可手動檢查離線資料更新。
2. **免費開放圖資平行融合與維基摘錄**（[services/locationService.ts](services/locationService.ts)）：
   - 以 `Promise.allSettled` 平行呼叫 Nominatim 反向地理編碼、中文維基百科 GeoSearch + 批次引言摘錄（`fetchWikiExtracts`）、Open-Meteo 即時氣象與 Overpass QL（複合查詢古蹟、景點、廟宇、藝文場館、公園／市場與交通／醫院／加油站，含 `out center;`）。
   - 內建三級速度突波濾波 + EMA 平滑與 50 m / 5 分鐘空間位移快取（Overpass 異常時每 60 秒單獨重試）。
3. **全台本島與離島雙軌離線資料庫與 OTA 熱更新**：
   - **文化景點與公園／市場**（[services/localAttractionService.ts](services/localAttractionService.ts)）：內建 [attractions.json](assets/data/attractions.json) 共 30121 筆，涵蓋全台本島各縣市及澎湖、金門、連江（馬祖）。
   - **生活補給與交通 POI**（[services/localPoiService.ts](services/localPoiService.ts)）：內建 [pois.json](assets/data/pois.json) 共 16813 筆超商、加油站、醫院與軌道車站離線備援。
   - **熱更新機制與狀態通知**（[services/dataUpdateService.ts](services/dataUpdateService.ts)）：啟動時與手動點擊版本號時比對遠端 [data_version.json](assets/data/data_version.json)，以 512 KB 分塊寫入 `AsyncStorage` 即時更新記憶體資料，同步於畫面回報檢查／下載／完成狀態，並於更新完成後發送系統本地通知。
4. **區域導遊情境評估與 4 點結構化導覽**：
   - [guideContextService.ts](services/guideContextService.ts) 與 [GuideBanner.tsx](components/GuideBanner.tsx)：離線判定 2026 至 2027 年台灣國定假日／週末、雨天或晨昏步行建議及推薦首站。
   - [geminiService.ts](services/geminiService.ts) 與 [BulletTranscript.tsx](components/BulletTranscript.tsx)：串接 Gemini Flash 模型鏈（`gemini-3.5-flash-lite` 自動備援），直接輸出 4 點結構化字卡（區域亮點、在地故事、漫遊建議、交通與補給），並透過 `recentLandmarks` 維持 30 分鐘不重複過濾。
5. **鎖定畫面語音與 150 m 地理圍欄**：
   - [speechService.ts](services/speechService.ts)：使用 `expo-audio` 啟用靜音模式發聲、背景播放與 `duckOthers` 音訊閃避，搭配 `expo-speech`（`zh-TW`）朗讀。
   - [geofenceService.ts](services/geofenceService.ts)：背景位置更新時優先註冊離線文化景點與交通樞紐（不足時補充維基條目）150 m 地理圍欄，進入圍欄且 6 小時內未推播時發送高優先級通知與「立即收聽」（`PLAY_NOW`）按鈕。
6. **原生系統捷徑與每月 OSM ETL 自動化**：
   - [plugins/withNativeShortcuts.js](plugins/withNativeShortcuts.js)：自動注入 iOS 16+ `NarrateLocationIntent.swift` 與 Android 14+ 相容之 `GeoVoiceTileService.kt`。
   - [scripts/etl_osm_data.py](scripts/etl_osm_data.py) 與 [.github/workflows/monthly-update.yml](.github/workflows/monthly-update.yml)：每月自動更新全台 20 區離線資料並同步遞增 [data_version.json](assets/data/data_version.json)。

## 專案目錄結構

```text
GEO-VOICE/
├── App.tsx                               # 主畫面、啟動整合按鈕、按需語音與 OTA 狀態顯示
├── index.ts                              # Expo App 進入點
├── app.json                              # Expo 設定（版本、versionCode、權限、Plugins）
├── package.json                          # 相依套件、檢查與 Release 建置指令
├── tsconfig.json                         # TypeScript 嚴格模式設定
├── vitest.config.ts                      # Vitest 單元測試設定
├── .env.example                          # 環境變數範本（Gemini Key、選用 CDN 位址）
├── AGENTS.md                             # 專案開發、建置與 Git 同步規範
├── CHANGELOG.md                          # 版本變更紀錄
├── LICENSE                               # 授權條款
├── assets/
│   ├── icon.png / splash-icon.png        # App 圖示與啟動畫面圖資（含 Android Adaptive Icon）
│   └── data/
│       ├── attractions.json              # 全台離線文化景點／公園／市場資料庫（30121 筆）
│       ├── pois.json                     # 全台離線超商／醫院／加油站／車站資料庫（16813 筆）
│       └── data_version.json             # 離線資料版本與筆數清單
├── components/
│   ├── BulletTranscript.tsx              # 4 點結構化字卡元件
│   ├── GuideBanner.tsx                   # 區域導遊情境橫幅元件
│   └── theme.ts                          # 系統主題配色與文字效能常數
├── plugins/
│   └── withNativeShortcuts.js            # iOS AppIntents / Android TileService Plugin
├── scripts/
│   ├── build_release_apk.ps1             # 自動遞增版本號並編譯標記版號之 Release APK
│   ├── etl_osm_data.py                   # 全台文化景點與生活補給 OSM Overpass ETL 腳本
│   └── test_etl_osm_data.py              # ETL 單元測試（unittest）
├── services/
│   ├── spatialConfig.ts                  # 空間半徑、速度門檻、API 與 CDN 端點常數
│   ├── locationService.ts                # GPS、速度濾波、空間快取與免費圖資融合
│   ├── localAttractionService.ts         # 離線文化景點與公園／市場檢索
│   ├── localPoiService.ts                # 離線生活補給 POI 檢索
│   ├── dataUpdateService.ts              # 離線資料庫 CDN OTA 更新與狀態通知服務
│   ├── guideContextService.ts            # 台灣假日與區域步行情境評估
│   ├── memoryService.ts                  # 共用 Haversine 距離計算與記憶工具
│   ├── geminiService.ts                  # 4 點結構化 AI 導覽產生器
│   ├── speechService.ts                  # Audio Ducking 與 zh-TW TTS 播報
│   ├── geofenceService.ts                # 150 m 地理圍欄與互動通知
│   └── __tests__/
│       ├── dataUpdateService.test.ts     # OTA 更新與分塊快取單元測試
│       ├── guideContextService.test.ts   # 假日與區域導覽情境單元測試
│       └── locationService.test.ts       # 定位、快取、視線與 Overpass 容錯測試
└── .github/workflows/
    ├── ci.yml                            # TypeScript、Vitest 與 Python ETL 自動檢查
    └── monthly-update.yml                # 每月 15 日全台離線 OSM 資料與清單更新排程
```

## 開發與維護流程

### 1. 環境設定

複製 [.env.example](.env.example) 為 `.env`，填入 Gemini API Key（如有自訂圖資 CDN 可選填 `EXPO_PUBLIC_DATA_CDN_URL`）：

```env
EXPO_PUBLIC_GEMINI_API_KEY=your_gemini_api_key_here
# EXPO_PUBLIC_DATA_CDN_URL=https://cdn.jsdelivr.net/gh/pchouse39/geo-voice@main/assets/data
```

### 2. 型別檢查與自動化測試

```bash
npm install
npm run typecheck
npm test
npm run test:py
npx expo-doctor
```

### 3. 編譯含版本號的 Android 獨立 Release APK（Windows）

每次產出新版本 APK 一律透過自動化腳本遞增版本號（`patch` / `minor` / `major`），同步更新 [app.json](app.json)、[package.json](package.json) 與 `android/app/build.gradle` 的 `versionCode` 與 `versionName`，完成檢查後產出 `GeoVoice-v<version>-b<versionCode>.apk`：

```powershell
# 自動遞增 patch 版本號並編譯
npm run build:apk

# 遞增 minor / major 版本號並編譯
npm run build:apk:minor
npm run build:apk:major
```

輸出位置：
- 版號封存檔：`android/app/build/outputs/apk/release/GeoVoice-v<version>-b<versionCode>.apk`
- 標準輸出檔：`android/app/build/outputs/apk/release/app-release.apk`

### 4. 手動執行全台離線資料 ETL

```bash
python scripts/etl_osm_data.py --mode all --city all
```
