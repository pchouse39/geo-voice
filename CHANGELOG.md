# GeoVoice 版本更新紀錄

本檔案記錄各發佈版本的功能演進、離線資料庫規模與建置規範變更。

## [2.3.1] - 2026-12-17（結構校準與系統主題跟隨修正）

### 調整與修正
- **修正系統主題跟隨設定**：[app.json](app.json) 之 `userInterfaceStyle` 由 `dark` 調整為 `automatic`，確保 [App.tsx](App.tsx) 可完整依 Android／iOS 系統設定切換日夜主題。
- **補齊維護檔案結構一致性**：更新 [README.md](README.md) 完整專案目錄樹與環境變數說明、補充 [.env.example](.env.example) 之 `EXPO_PUBLIC_DATA_CDN_URL` 範本，並於 [AGENTS.md](AGENTS.md) 明確對齊測試清單與模組職責。

## [2.3.0] - 2026-12-16（極簡收斂介面、按需語音與離線資料庫熱更新機制）

### 介面精簡與體驗調整
- **頂部收斂為啟動按鍵並整合區域名**：移除原頂端工具列，將啟動按鍵置頂；探索完成後直接將區域名稱整合顯示於按鍵上，並刪除卡片內重複標題。
- **預設關閉自動語音，改為按需啟動**：探索完成後先顯示條列重點，使用者有需要時再點擊卡片內「語音導覽」播放（背景圍欄「立即收聽」通知除外）。
- **取消快報模式與方位額外顯示**：移除 `快報／詳報` 雙軌切換與高速快閃播報，[services/geminiService.ts](services/geminiService.ts) 統一輸出 4 點精簡重點；資訊列移除 `方位` 標籤與距離方位前綴，讓出顯示空間。
- **跟隨系統字體大小與排版提速**：移除手動字體縮放控制，改為原生跟隨系統字體設定；[components/theme.ts](components/theme.ts)、[components/GuideBanner.tsx](components/GuideBanner.tsx) 與 [components/BulletTranscript.tsx](components/BulletTranscript.tsx) 導入靜態字體族、Android `includeFontPadding: false`、`textBreakStrategy="simple"` 與 `React.memo`。
- **極簡頁尾**：底部僅保留版本號顯示（點擊可手動檢查資料更新）。

### 離線資料庫 OTA 更新機制
- 新增 [assets/data/data_version.json](assets/data/data_version.json) 與 [services/dataUpdateService.ts](services/dataUpdateService.ts)：支援啟動與手動檢查 CDN 版本、512 KB 分塊 `AsyncStorage` 持久化、即時更新記憶體景點／補給資料，並提供檢查／下載／更新狀態提示與 `expo-notifications` 系統通知。
- 更新 [scripts/etl_osm_data.py](scripts/etl_osm_data.py) 與 [.github/workflows/monthly-update.yml](.github/workflows/monthly-update.yml) 於新增資料時自動遞增 `data_version.json`。

## [2.2.0] - 2026-12-16（聚焦文化景點與生活補給＋全台補齊）

### 架構精簡與刪除項目
- **移除實價登錄與社區建案架構**：刪除 `services/localCommunityService.ts`、`services/__tests__/localCommunityService.test.ts`、`assets/data/communities.json`、`assets/data/version.json`、`scripts/geocode_cache.json`、原實價登錄與 Nominatim 正向地理編碼 ETL（`scripts/etl_communities.py` 及對應測試）。
- **簡化即時 Overpass 查詢與介面**：`services/locationService.ts` 移除建物與樓層查詢（保留文化景點與生活補給），[App.tsx](App.tsx) 移除社區同步邏輯並於頁尾顯示離線文化景點與生活補給總筆數。

### 全台離線資料庫擴充
- 新增 [scripts/etl_osm_data.py](scripts/etl_osm_data.py) 與 [scripts/test_etl_osm_data.py](scripts/test_etl_osm_data.py)，擴充涵蓋全台本島與澎湖、金門、連江共 20 個生活圈區塊：
  - `assets/data/attractions.json`：擴充至 **30121 筆**文化景點、古蹟、廟宇、公園與傳統市場。
  - `assets/data/pois.json`：擴充至 **16813 筆**超商、加油站、醫院與軌道車站。
- 更新 `.github/workflows/monthly-update.yml` 改為每月定期更新全台 OSM 文化景點與生活補給資料。

### 驗證狀態
- Vitest 單元測試（2 檔、17 項測試）全數通過。
- Python ETL 單元測試（5 項測試）全數通過。
- `npx tsc --noEmit` 型別檢查通過（無錯誤）。

## [2.1.0] - 2026-12-16（區域導遊核心轉型）

### 新增功能
- 導入區域導遊情境引擎（`services/guideContextService.ts`、`components/GuideBanner.tsx`）、維基百科條目首段摘要（`fetchWikiExtracts`）、30 分鐘不重複記憶過濾與雙通道 `VOICE:`／`SCREEN:` 輸出。
- 新增 `scripts/build_release_apk.ps1` 與 `.github/workflows/ci.yml`，規範每次編譯 APK 自動遞增版本號並產出 `GeoVoice-v<version>-b<versionCode>.apk`。
- 移除舊版司機決策模組。

## [2.0.0]

- 初始 GeoVoice v2.0 建置，包含單螢幕極簡介面、背景地理圍欄通知與 iOS AppIntents／Android Quick Settings Tile 原生捷徑。
