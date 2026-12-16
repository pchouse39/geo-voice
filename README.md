# GeoVoice（Capacitor 純單機離線導遊與 GPS 搜尋版）

100% 離線運行、零 Gemini API Key、零雲端後端（無 Cloudflare／無外部 AI 依賴）之純單機 Android APK 應用。採用 **Capacitor 8 ＋ WebView ＋ 預載 SQLite ＋ Android 原生 TTS** 架構，內建全台灣本島與離島共 46934 筆文化景點與生活補給點位，支援「即時 GPS 探索比對」、「全台離線關鍵字搜尋」與「有網路時雙軌手動／自動圖資更新」。

## 核心特色

1. **預載 SQLite 離線資料庫（手機本地儲存）**：
   - 透過 [build_offline_db.py](scripts/build_offline_db.py) 於打包階段預編譯 `geovoice_offline.db`，收錄 30121 筆文化景點／公園／市場、16813 筆超商／車站／醫院／加油站（合計 46934 筆）與台灣 135 區鄉鎮定位索引。
   - 支援 `(lat, lng)` 空間索引與關鍵字離線檢索，並將公版圖資（`places`）與個人收藏筆記（`user_bookmarks`）嚴格分表隔離。
2. **離線「探索」與「搜尋 ＋ GPS 距離比對」雙核心**（[src/app_controller.ts](src/app_controller.ts)、[src/guide_engine.ts](src/guide_engine.ts)）：
   - **探索分頁**：頂部配置整合型啟動按鍵，定位後直接將離線判定之「縣市鄉鎮 · 最近地標」顯示於按鍵上；支援 `500 m`／`1 km`／`3 km` 切換，並由本地規則引擎結合 2026 至 2027 年台灣假日行事曆即時產出 4 點結構化導覽卡（無需任何 API Key）。
   - **搜尋分頁**：離線輸入關鍵字並搭配分類篩選全台灣資料，可隨時結合目前 GPS 座標即時測距並由近到遠排序；點擊任一項目可收藏、撰寫離線筆記，或以 `geo:` URI 喚醒手機既有離線地圖導航。
   - **預設靜音，按需語音**（[src/native/tts.ts](src/native/tts.ts)、[NativeTtsPlugin.java](android/app/src/main/java/com/geovoice/app/NativeTtsPlugin.java)）：預設僅呈現文字卡，需要收聽時再點擊「語音朗讀」，直接呼叫 Android 原生離線 `TextToSpeech`（`zh-TW`）與 `AudioManager` 閃避發聲。
3. **雙軌線上資料庫更新機制（有網路時啟用）**（[src/native/updater.ts](src/native/updater.ts)）：
   - **方案 1（GitHub 靜態檔案更新）**：手動檢查或於 Wi-Fi 環境依 7 天冷卻自動檢查 `data_version.json`，透過原子性 SQLite Transaction 寫入最新全台圖資，保留個人收藏且不需重裝 APK。
   - **方案 2（單區 3 km Overpass 即時補抓）**：於現場可手動查詢當前 GPS 方圓 3 km 最新公開 OSM 景點與超商，即時匯入手機 SQLite。
   - 更新過程於畫面即時回報進度狀態，完成後發送本機通知。
4. **個人備份與極簡系統體驗**：
   - 支援單機 JSON 匯出／匯入收藏與筆記（[src/native/backup.ts](src/native/backup.ts)）。
   - 全站採用 `100% rem` 字級與 CSS `prefers-color-scheme`，完整跟隨手機系統字體大小與日夜主題；底部僅顯示版本號，並附帶 Android 下拉快速設定磁貼（[GeoVoiceTileService.java](android/app/src/main/java/com/geovoice/app/GeoVoiceTileService.java)）。

## 專案目錄結構

```text
GEO-VOICE/
├── capacitor.config.ts                   # Capacitor 8 設定（appId: com.geovoice.app, SQLite, HTTP）
├── package.json                          # 打包、測試與 Release APK 自動版號指令
├── tsconfig.json                         # TypeScript 嚴格編譯設定
├── vitest.config.ts                      # Vitest 單元測試設定
├── AGENTS.md                             # 開發規範、架構紅線與發佈政策
├── CHANGELOG.md                          # 版本更新紀錄
├── assets/
│   ├── icon.png                          # App 圖示來源
│   └── data/
│       ├── attractions.json              # 全台文化景點／公園／市場原始資料（30121 筆）
│       ├── pois.json                     # 全台超商／醫院／加油站／車站資料（16813 筆）
│       ├── tw_townships.json             # 台灣 135 區縣市鄉鎮座標索引
│       └── data_version.json             # 靜態圖資版本與筆數清單
├── public/
│   ├── index.html                        # 嚴格 CSP 之單頁三視圖殼層（探索／搜尋／本機庫）
│   ├── css/tokens.css & app.css          # 系統跟隨日夜主題與 100% rem 樣式
│   └── js/boot.js & main.js              # 前端進入點
├── src/
│   ├── types.ts & version.ts             # 型別定義與同步版本常數
│   ├── geo.ts                            # Haversine 測距與離線鄉鎮比對
│   ├── guide_engine.ts                   # 零 API Key 本地導覽規則引擎（含 2026–2027 假日）
│   ├── app_controller.ts                 # UI 互動與雙軌更新流程控制
│   └── native/
│       ├── db.ts                         # Capacitor SQLite 橋接與 MemoryGeoDb 測試替身
│       ├── updater.ts                    # 方案 1（靜態 CDN）＋ 方案 2（本區 3km Overpass）更新
│       ├── location.ts                   # @capacitor/geolocation 定位與快取降級
│       ├── tts.ts                        # Android 原生離線 TTS 橋接
│       └── backup.ts                     # 收藏 JSON 匯出匯入與 geo: 外開地圖
├── scripts/
│   ├── etl_osm_data.py                   # 全台 20 區 OSM 離線資料 ETL 腳本
│   ├── build_offline_db.py               # 預載 SQLite geovoice_offline.db 建置腳本
│   ├── test_etl_osm_data.py              # Python ETL 與 DB 建置單元測試
│   ├── build-web.mjs                     # 產生 .db 並以 esbuild 打包至 dist/
│   └── release-apk.mjs                   # 版號同步、全檢、cap sync 與 Gradle 編譯腳本
├── tests/
│   └── offline_engine.test.ts            # 離線搜尋、GPS 排序、收藏隔離與雙軌更新測試
├── android/                              # Capacitor Android 原生專案（NativeTtsPlugin / TileService）
└── .github/workflows/
    ├── ci.yml                            # TypeScript、Vitest、Python 測試與 Web 打包驗證
    └── monthly-update.yml                # 每月 15 日自動更新全台 OSM 離線 JSON 與清單
```

## 開發、測試與 APK 編譯

```powershell
# 1. 安裝相依與執行檢查
npm install
npm run typecheck
npm test
npm run test:py

# 2. 編譯網站資源與預載 SQLite 資料庫並同步至 Android
npm run cap:sync

# 3. 自動遞增版號、全數驗證並編譯正式命名之 Release APK
npm run apk:build
```

編譯完成之 APK 位於：`android/app/build/outputs/apk/release/GeoVoice-v<version>-b<versionCode>-release.apk`（若需正式金鑰簽章，可複製 [keystore.properties.example](android/keystore.properties.example) 為 `android/keystore.properties` 並放入金鑰庫）。
