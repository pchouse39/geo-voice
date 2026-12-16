# GeoVoice 版本更新紀錄

本檔案記錄各發佈版本的功能演進、離線資料庫規模與架構調整。

<!-- RELEASE_ENTRIES -->

## [3.0.0] - 2026-12-17（Capacitor ＋ 預載 SQLite ＋ 原生 TTS 零雲端大重構）

### 架構全面重構
- **遷移至 Capacitor 8 ＋ WebView**：移除 Expo、React Native、Gemini API Key 與所有強制性線上 API 依賴，改以 `TypeScript` ＋ `esbuild` ＋ `@capacitor-community/sqlite` 建置純單機 Android APK。
- **預載全台灣 SQLite 資料庫**：新增 [scripts/build_offline_db.py](scripts/build_offline_db.py) 與 [assets/data/tw_townships.json](assets/data/tw_townships.json)，預先封裝 46934 筆文化景點與生活補給及 135 區鄉鎮座標索引至手機端 `geovoice_offline.db`。
- **離線探索 ＋ 全台搜尋 ＋ GPS 距離比對**：實作本地規則導覽引擎（[src/guide_engine.ts](src/guide_engine.ts)）、離線關鍵字／分類搜尋搭配 GPS 距離即時排序，以及獨立不覆蓋之個人收藏筆記表（`user_bookmarks`）與 JSON 匯出匯入備份。
- **原生離線語音與雙軌更新機制**：新增 Android [NativeTtsPlugin.java](android/app/src/main/java/com/geovoice/app/NativeTtsPlugin.java)（離線 `zh-TW` TTS ＋ 音訊閃避，預設靜音按需啟動）、[GeoVoiceTileService.java](android/app/src/main/java/com/geovoice/app/GeoVoiceTileService.java) 快速磁貼，以及支援 **GitHub 靜態版本包（Wi-Fi 7 天節流自動／手動）＋ 本區 3 km Overpass 手動補抓** 之雙軌更新器（[src/native/updater.ts](src/native/updater.ts)）。
- **版本化 APK 自動封裝**：導入 [scripts/build-web.mjs](scripts/build-web.mjs) 與 [scripts/release-apk.mjs](scripts/release-apk.mjs)，支援簽章讀取與產出 `GeoVoice-v<version>-b<versionCode>-release.apk`。

## [2.3.1] - 2026-12-17（結構校準與系統主題跟隨修正）
- 調整原 Expo 版 `userInterfaceStyle` 與維護檔案。

## [2.3.0] - 2026-12-16（極簡收斂介面、按需語音與離線資料庫熱更新機制）
- 頂部收斂為主啟動按鍵並整合區域名、預設靜音、跟隨系統字體與 OTA 更新機制。

## [2.2.0] - 2026-12-16（聚焦文化景點與生活補給＋全台補齊）
- 移除實價登錄與社區建案架構，完成全台 20 區 30121 筆景點與 16813 筆生活補給擷取。
