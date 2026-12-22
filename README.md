# GeoVoice（Capacitor 純單機離線導遊與 GPS 搜尋版）

100% 離線運行、零 Gemini API Key、零雲端後端（無 Cloudflare／無外部 AI 依賴）之純單機 Android APK 應用。採用 **Capacitor 8 ＋ WebView ＋ 預載 SQLite ＋ Android 原生 TTS** 架構，內建全台灣本島與離島共 46335 筆經空間聚類去重之文化景點與生活補給點位（含 8894 筆門市分站、12970 筆正規化地址與 2762 筆景點／急診摘要）及完整 368 鄉鎮區錨點，支援「即時 GPS 探索比對」、「全台離線關鍵字搜尋」、「內建線條 SVG 重點圖示」與「有網路時雙軌手動／自動圖資更新」。

## 核心特色

1. **預載 SQLite 離線資料庫（手機本地儲存）**：
   - 透過 [build_offline_db.py](scripts/build_offline_db.py) 於打包階段預編譯 `geovoice_offline.db`，執行雙層空間聚類去重（合併 572 筆 OSM `node`/`way` 與 `culture`/`park` 重疊），收錄 46335 筆文化景點／公園／市場／便利商店／車站／醫院／加油站（含 8894 筆 `branch`、12970 筆 `address` 與 2762 筆 `summary`）及全台完整 368 鄉鎮區定位索引。
   - 建立複合空間索引 `(category, lat, lng)`、`branch` 索引、SQL 預排序截斷、`ESCAPE '\'` 萬用字元跳脫與交易互斥鎖；採多列分批原子寫入（每批 75 筆，`ON CONFLICT DO UPDATE` 保留非空 `branch`/`address`/`summary`），並將 `places` 與個人 `user_bookmarks` 嚴格隔離。
2. **離線「探索」與「搜尋 ＋ GPS 距離比對」雙核心**（[src/app_controller.ts](src/app_controller.ts)、[src/guide_engine.ts](src/guide_engine.ts)）：
   - **探索分頁**：頂部整合啟動按鍵，定位後直接顯示離線判定之「縣市鄉鎮 · 最近地標」；支援 `500 m`／`1 km`／`3 km` 切換與 2026 至 2027 年台灣假日行事曆 4 點導覽卡（免 API Key）。
   - **搜尋分頁**：離線輸入關鍵字（支援一鍵清除與前綴優先排序）並搭配分類篩選全台灣資料，可隨時結合目前 GPS 座標即時排序，點擊卡片即可跨分頁同步收藏或透過 `geo:` 外開離線地圖導航。
   - **預設靜音，按需語音**（[src/native/tts.ts](src/native/tts.ts)、[NativeTtsPlugin.java](android/app/src/main/java/com/geovoice/app/NativeTtsPlugin.java)）：預設僅顯示文字卡，需要時點擊「語音朗讀」，播畢或中止時自動觸發 `ttsFinished` 事件還原按鍵狀態。
3. **雙軌線上資料庫更新機制（有網路時啟用）**（[src/native/updater.ts](src/native/updater.ts)）：
   - **方案 1（GitHub 靜態檔案更新）**：手動檢查或於 Wi-Fi 環境依 7 天冷卻自動檢查 `data_version.json`，透過分批 SQLite Transaction 寫入最新圖資，保留個人收藏。
   - **方案 2（單區 3 km Overpass 即時補抓）**：現場可手動查詢當前 GPS 方圓 3 km 最新公開 OSM 景點與超商，即時匯入手機 SQLite。
4. **個人備份與極簡系統體驗**：
   - 支援單機 JSON 匯出、檔案選取匯入及貼上 JSON 匯入（`<dialog closedby="any">` 對話框）（[src/native/backup.ts](src/native/backup.ts)）。
   - 全站採用 `100% rem` 字級，支援三段式日夜視覺風格切換（跟隨系統自動／日間亮色／夜間深色，於「探索」頁一鍵循環或「本機庫」下拉指定，同步寫入 SQLite 與 `localStorage` 防閃爍）（[src/theme.ts](src/theme.ts)）；底部僅顯示版本號，並附帶 Android 下拉快速設定磁貼（[GeoVoiceTileService.java](android/app/src/main/java/com/geovoice/app/GeoVoiceTileService.java)）。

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
│       ├── attractions.json              # 全台文化景點／公園／市場資料（30116 筆，含可選地址與摘要）
│       ├── pois.json                     # 全台便利商店／醫院／加油站／車站資料（16791 筆，含可選門市、地址與急診摘要）
│       ├── tw_townships.json             # 台灣完整 368 鄉鎮區中心座標索引
│       └── data_version.json             # 靜態圖資版本與筆數清單
├── public/
│   ├── index.html                        # Material Design 3 嚴格 CSP 之四頁籤與 Bottom Sheet 殼層
│   ├── css/tokens.css & app.css          # M3 Tonal 色階（導航藍橘）、響應式 Navigation Bar/Rail 與 100% rem 樣式
│   └── js/boot.js & main.js              # 前端進入點
├── src/
│   ├── types.ts & version.ts             # 型別定義與同步版本常數
│   ├── state.ts                          # 跨分頁集中式狀態管理
│   ├── theme.ts                          # 日夜視覺風格切換（自動／日間／夜間）與持久化
│   ├── geo.ts                            # Haversine 測距、ROUND_HALF_UP buildPlaceKey、共用驗證與快速鄉鎮比對
│   ├── place_display.ts                  # 8 方位距離標記、門市／路名標題格式化與鄰近參考地標消歧
│   ├── guide_engine.ts                   # 零 API Key 本地導覽規則引擎（含 2026–2027 假日）
│   ├── app_controller.ts                 # 主流程編排器
│   ├── views/
│   │   ├── dom.ts                        # DOM 輔助、M3 Snackbar（含復原動作）與 Dialog 關閉輔助
│   │   ├── icons.ts                      # 離線 CSP 安全內建線條 SVG 圖示模組（分類／方位箭頭／操作／導覽）
│   │   ├── place_card.ts                 # 共用景點卡片與單筆操作 Bottom Sheet
│   │   ├── explore_view.ts               # GPS 探索、Top App Bar、分段半徑鈕、Extended FAB 與 Mini Player
│   │   ├── search_view.ts                # M3 藥丸搜尋列、Filter Chips 與離線查詢控制器
│   │   ├── saved_view.ts                 # 個人收藏、即時筆記與刪除復原 Snackbar 控制器
│   │   └── settings_view.ts              # 離線庫統計、雙軌同步、主題分段鈕、策略單選與備份還原控制器
│   └── native/
│       ├── schema.ts                     # SQLite Schema 與批次大小常數
│       ├── memory_db.ts                  # Web 預覽與單元測試用記憶體資料庫替身
│       ├── db.ts                         # Capacitor SQLite 連線、交易互斥鎖、非破壞性 UPSERT 與查詢
│       ├── updater.ts                    # 方案 1（靜態 CDN）＋ 方案 2（本區 3km Overpass）更新（HTTPS／執行鎖）
│       ├── location.ts                   # @capacitor/geolocation 定位、授權檢查與快取降級
│       ├── tts.ts                        # Android 原生離線 TTS 與結束事件監聽
│       └── backup.ts                     # 收藏 JSON 匯出匯入（Cache／Blob 下載與輸入驗證）及 geo: 外開地圖
├── scripts/
│   ├── etl_osm_data.py                   # 全台 20 區 OSM 離線資料 ETL 腳本（含延伸標籤與 --mode enrich）
│   ├── enrich_cvs_stores.py              # 超商多源門市與地址離線補齊與衝突仲裁腳本
│   ├── build_offline_db.py               # 預載 SQLite geovoice_offline.db 建置腳本
│   ├── test_etl_osm_data.py              # Python ETL 與 DB 建置單元測試
│   ├── build-web.mjs                     # 產生 .db 並以 esbuild 打包至 dist/
│   └── release-apk.mjs                   # 版號同步、全檢、cap sync 與 Gradle 編譯腳本
├── tests/
│   └── offline_engine.test.ts            # 離線搜尋、批次寫入、收藏隔離與雙軌更新測試
├── android/                              # Capacitor Android 原生專案（NativeTtsPlugin / TileService）
└── .github/workflows/
    ├── ci.yml                            # TypeScript、Vitest、Python 測試與 Web 打包驗證
    └── monthly-update.yml                # 每月 15 日自動執行 --mode enrich 補齊門市與地址並更新清單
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

編譯完成之 APK 位於：`android/app/build/outputs/apk/release/GeoVoice-v<version>-b<versionCode>-release.apk`。
