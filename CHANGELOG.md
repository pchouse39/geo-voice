# GeoVoice 版本更新紀錄

本檔案記錄各發佈版本的功能演進、離線資料庫規模與架構調整。

<!-- RELEASE_ENTRIES -->
## [3.6.0] - 2026-12-23
- 導入完整 Material You (Material Design 3) 導覽與功能表架構：Tonal 色階、4 頁籤（探索/搜尋/收藏/設定）含 Navigation Bar/Rail 響應式切換、Small Top App Bar、分段半徑/主題鈕、藥丸搜尋列與 Filter Chips、Extended FAB、TTS Mini Player、原生 dialog Bottom Sheet 與 Snackbar 刪除復原

## [3.5.0] - 2026-12-23
- 雙層空間去重（合併 572 筆 node/way 與 culture/park 重疊，46335 筆零 120m 重複）並導入離線 CSP 安全內建線條 SVG 重點圖示（7 類分類、動態方位箭頭、操作鈕與底部導覽）

## [3.4.0] - 2026-12-22
- 資料品質全面清洗與升級（三批全上）：清除 2055 筆誤入旅宿/露營區與 43 筆孤立捷運出口、22 縣市白名單歸零錯誤縣市、統一 123 筆品牌名稱、門牌補號下沉至建置與同步層、guide_engine 共用顯示格式、補齊 2762 筆古蹟/藝文/急診 summary

## [3.3.0] - 2026-12-22
- 超商門市多源離線補齊與衝突仲裁（A+B+C）：branch 升至 8966 筆（超商 60.7%）、address 升至 15040 筆，過濾 9020 筆公司登記流水號、正規化 245 筆重複品牌前綴並保留 386 筆既有 OSM 門市名

## [3.2.1] - 2026-12-22
- 補抓大台北與基隆超商地址（address 增至 14674 筆）、monthly-update.yml 改用 --mode enrich、新增門牌自動補號與收藏頁 branch/address 欄位遷移顯示

## [3.2.0] - 2026-12-22
- 列表位置辨識全面升級（方案 1+2+3）：補齊全台 368 鄉鎮區錨點、ETL 補抓 8471 筆門市分站與 14414 筆地址（總計 49008 筆，同名衝突降 53.2%）、SQLite branch 欄位自動遷移與搜尋、前端 8 方位距離標記與鄰近參考地標消歧

## [3.1.2] - 2026-12-19
- 套用方案 A 高對比導航藍橘色系（主 CTA 橘／導航藍分層）、7 類地點分類語意徽章、反轉色 Toast、等寬距離膠囊、focus-visible 外框與 forced-colors 支援

## [3.1.1] - 2026-12-19
- 全面程式碼審查重構：拆分 schema/memory_db/db、交易互斥鎖與非破壞性 UPSERT、HTTPS 與座標/類別白名單驗證、前端競態防護、NativeTtsPlugin 執行緒安全與 allowBackup=false


## [3.1.0] - 2026-12-17（日夜視覺風格切換功能）

### 新增功能
- **三段式日夜視覺風格切換**：新增 [src/theme.ts](src/theme.ts) 與 [tokens.css](public/css/tokens.css) `data-theme="light" / "dark"` 樣式覆寫，支援 `跟隨系統（自動）`、`日間亮色風格` 與 `夜間深色風格`；於「探索」控制列加入一鍵循環按鍵，並於「本機庫」同步配置下拉選單。
- **零閃爍啟動載入**：設定持久化至 SQLite `app_settings`（`theme_mode`）並鏡像至 `localStorage`，由 [boot.js](public/js/boot.js) 於首次繪製前套用。

## [3.0.2] - 2026-12-17（更換活潑風格 App 圖示與啟動畫面）

### 視覺資產更新
- **新版圖示設計**：於 [assets/icon.png](assets/icon.png) 與 `android/app/src/main/res/mipmap-*` 全面更換為立體圓潤風格之地圖定位角色圖示（天藍漸層底搭配亮橘耳機、聲波、星芒與指南針元素），同步更新圓形圖示、Adaptive Icon 背景色票（`#1EA7DE`）與各解析度 `splash.png` 啟動畫面。

## [3.0.1] - 2026-12-17（架構重構：SQLite 批次寫入、TTS 狀態閉環與視圖模組化）

### 重構與效能優化
- **多列批次 SQLite 寫入與防呆**：`upsertPlacesTransaction()` 改採每批 80 筆多列參數化寫入，大幅減少跨 Capacitor Bridge 往返；`openOfflineDatabase()` 新增空庫自動補複製防護，`toggleBookmark()` 改採單列存在檢查，並補上 `(category, lat, lng)` 複合索引與前綴相關度排序。
- **Android 原生 TTS 結束事件閉環**：[NativeTtsPlugin.java](android/app/src/main/java/com/geovoice/app/NativeTtsPlugin.java) 與 [src/native/tts.ts](src/native/tts.ts) 新增 `ttsFinished` 事件監聽，播畢時自動還原按鈕狀態。
- **前端視圖拆分與標準分類統一**：將 `app_controller.ts` 拆分為 [src/state.ts](src/state.ts) 與 `src/views/`（`explore_view`、`search_view`、`library_view`、`place_card`），跨分頁同步收藏狀態；統一便利商店分類為 `convenience` 並共用 `buildPlaceKey()`；搜尋頁加入一鍵清除按鈕，備份匯入新增 `<dialog closedby="any">` 貼上 JSON 對話框。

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
