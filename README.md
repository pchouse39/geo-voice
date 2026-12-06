# GeoVoice (v2.0 路測強化版)

100% 免費 API、零維運成本的極簡語音導覽與生活圈探索 App，基於 Expo SDK 58（React Native 0.88 + TypeScript）建構。

## 核心特色

1. **Zero-UI 極簡對講機介面**（[App.tsx](App.tsx)）：iOS Dark Mode 視覺設計，支援頂部模式切換（「文史景點」／「建案與生活圈」）、中央呼吸燈探索按鈕、`expo-haptics` 觸覺回饋，以及 `geovoice://narrate` Deep Link 冷啟動／背景喚醒自動導覽。
2. **免費開放圖資平行融合**（[services/locationService.ts](services/locationService.ts)）：
   - 使用 `Promise.allSettled` 平行呼叫 Nominatim（含自訂 `User-Agent`）、中文維基百科 GeoSearch 與 Overpass QL（單次複合查詢文史地標、`building:levels` 社區大樓與生活機能，含 `out center;`）。
   - 內建 GPS 誤差（> 25 m）與羅盤未校準自動降級（關閉 ±40° 視線過濾）、三級速度突波濾波 + EMA 平滑，以及 50 m / 5 分鐘空間位移快取。
3. **三層建案資料庫與 CDN 熱更新**（[services/localCommunityService.ts](services/localCommunityService.ts)）：
   - 記憶體 + AsyncStorage + 內建 [assets/data/communities.json](assets/data/communities.json) 三層架構，啟動時背景比對 jsDelivr CDN `version.json` 並靜默熱更新。
4. **雙模式 × 移動速度 × 3 層故事接力 AI 敘事**（[services/geminiService.ts](services/geminiService.ts)、[services/memoryService.ts](services/memoryService.ts)）：
   - 串接 Gemini Flash API（支援 `gemini-3.5-flash-lite` 自動備援），時速 > 30 km/h 自動切換 40 字以內快閃播報；步行模式依 200 m / 2 小時內按壓次數切換 3 層故事接力並避開已講地標。
5. **鎖定畫面語音與 150 m 地理圍欄**（[services/speechService.ts](services/speechService.ts)、[services/geofenceService.ts](services/geofenceService.ts)）：
   - 使用 `expo-audio` 啟用靜音模式發聲、背景播放與 `duckOthers` 音訊閃避，搭配 `expo-speech`（`zh-TW`）朗讀。
   - 位置更新時註冊 1.5 km 內前 10 大維基百科地標 150 m 圍欄，進入圍欄且 6 小時內未推播時發送高優先級通知與「立即收聽」（`PLAY_NOW`）按鈕。
6. **原生系統捷徑與每月實價登錄 ETL**：
   - [plugins/withNativeShortcuts.js](plugins/withNativeShortcuts.js)：自動注入 iOS 16+ `NarrateLocationIntent.swift`（動作按鈕 / Siri）與 Android 14+ 相容之 `GeoVoiceTileService.kt`（快速設定磁貼）。
   - [scripts/etl_communities.py](scripts/etl_communities.py) 與 [.github/workflows/monthly-update.yml](.github/workflows/monthly-update.yml)：每月 15 日自動下載內政部實價登錄 `lvr_landcsv.zip`，清洗預售建案並經 Nominatim Geocoding 寫回 `main` 分支。

## 專案目錄結構

```text
GEO-VOICE/
├── App.tsx                               # Zero-UI 主畫面與導覽流程控制
├── app.json                              # Expo 設定（權限、Deep Link、Plugins）
├── assets/data/
│   ├── communities.json                  # 建案座標與樓層資料庫
│   └── version.json                      # 資料庫版本與筆數資訊
├── plugins/
│   └── withNativeShortcuts.js            # iOS AppIntents / Android TileService Plugin
├── scripts/
│   └── etl_communities.py                # 內政部實價登錄 ETL 腳本
├── services/
│   ├── spatialConfig.ts                  # 空間半徑、速度門檻、API 端點常數
│   ├── locationService.ts                # GPS、羅盤降級、速度濾波、空間快取與圖資查詢
│   ├── localCommunityService.ts          # 三層建案資料庫與 CDN 熱更新
│   ├── memoryService.ts                  # 24 小時記憶管理與 200m/2h 故事接力
│   ├── geminiService.ts                  # 雙模式動態 Prompt 與 Gemini API 呼叫
│   ├── speechService.ts                  # Audio Ducking 與 zh-TW TTS 播報
│   └── geofenceService.ts                # 150m 地理圍欄與互動通知
└── .github/workflows/monthly-update.yml  # 每月 15 日自動更新排程
```

## 快速開始

### 1. 環境設定

複製 [.env.example](.env.example) 為 `.env`，並填入您的 Gemini API Key 與 GitHub CDN 路徑：

```env
EXPO_PUBLIC_GEMINI_API_KEY=your_gemini_api_key_here
EXPO_PUBLIC_COMMUNITY_CDN_URL=https://cdn.jsdelivr.net/gh/pchouse39/geo-voice@main/assets/data
```

### 2. 安裝相依與型別檢查

```bash
npm install
npx tsc --noEmit
npx expo-doctor
```

### 3. 編譯 Android 獨立版 APK（Windows）

若要產出不需連接電腦即可戶外路測的 Release APK：

```powershell
Get-Content .env | ForEach-Object { if ($_ -match '^\s*([^#=]+?)\s*=\s*(.+?)\s*$') { [Environment]::SetEnvironmentVariable($matches[1], $matches[2], 'Process') } }
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
$env:JAVA_HOME = "C:\Program Files\Android\Android Studio\jbr"
$env:Path = "$env:JAVA_HOME\bin;$env:ANDROID_HOME\platform-tools;$env:Path"
cd android
.\gradlew.bat assembleRelease
```

產出檔案位於 `android/app/build/outputs/apk/release/app-release.apk`。若手機阻擋 `adb install`，可使用 `adb push` 傳送至下載資料夾安裝：

```bat
adb push android\app\build\outputs\apk\release\app-release.apk /sdcard/Download/GeoVoice-release.apk
```

### 4. 手動執行實價登錄 ETL

```bash
python scripts/etl_communities.py --mode remote --max-geocode 300
# 或讀取本地檔案：
python scripts/etl_communities.py --mode local --input path/to/lvr_landcsv.zip
```
