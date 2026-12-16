# AGENTS.md — GeoVoice (Expo SDK 58 / React Native 0.88 + TypeScript)

This is an Expo / React Native mobile application (`GeoVoice`, Regional Tour Guide edition). Prioritize mobile-first patterns, offline resilience, battery/network efficiency, and cross-platform compatibility.

## Expo SDK & Runtime Rules

- Current Expo major version in `package.json`: **SDK 58** (`~58.1.1`), React `19.3.0`, React Native `0.88.1`, TypeScript `~6.0.3`.
- Always verify Expo SDK 58 APIs against official docs (`https://docs.expo.dev/versions/v58.0.0/` or `https://docs.expo.dev/llms.txt`) before changing native modules.
- **Audio**: Use `expo-audio` (`setAudioModeAsync` with `playsInSilentMode`, `shouldPlayInBackground`, `interruptionMode: 'duckOthers'`) — do NOT use legacy `expo-av`.
- **Runtime compatibility**: Code runs on Hermes (React Native), not browser DOM or Node.js. Do NOT use browser-only APIs (`window`, `document`) or `AbortSignal.timeout()` without checking Hermes support; use `AbortController` + `setTimeout` + `clearTimeout`.

## Project Architecture (Single-Screen Regional Tour Guide)

- Entry point: `index.ts` registers `App.tsx` directly (no `expo-router` / `src/app/` directory in this project).
- Focused scope: **Cultural attractions & living supplies** (no LVR real-estate CSV pipeline, no Nominatim forward geocoding, no residential community-building database, no flash-briefing mode).
- Minimal converged UI principles in `App.tsx` & `components/`:
  - **Top Start Button**: No top toolbar; starts directly with the Start button (`啟動導覽`), integrating the resolved district/road name directly onto the button title after exploration completes.
  - **Text-first by default**: Speech is opt-in (tap `語音導覽` / `停止語音` when needed, or triggered via background geofence `PLAY_NOW` notification).
  - **System typography & font optimization**: Follows OS system font size (`allowFontScaling` default) and OS dark/light scheme; uses `FAST_TEXT_PROPS` (`includeFontPadding: false`, `textBreakStrategy: 'simple'` on Android), static `StyleSheet` sizes, and `React.memo` components without extra compass orientation clutter in UI chips.
  - **Minimal footer & OTA updates**: Bottom displays only `v<version>` (tapping triggers manual offline DB sync check with status toast + notification).
- UI presentation components live in `components/`:
  - `components/theme.ts`: System light/dark theme tokens and Android/iOS typography performance constants (`SYSTEM_FONT_REGULAR`, `SYSTEM_FONT_MEDIUM`, `FAST_TEXT_PROPS`).
  - `components/GuideBanner.tsx`: Regional atmosphere badge, holiday/weather summary, and nearest landmark hint.
  - `components/BulletTranscript.tsx`: 4-bullet transcript card renderer (`區域亮點`, `在地故事`, `漫遊建議`, `交通與補給`).
- Keep all spatial, sensor, AI, speech, memory, context, OTA update, and geofence business logic in `services/`:
  - `services/spatialConfig.ts`: Central constants (geofence radii, ±40° sightline angle, speed thresholds, cache TTL, API endpoints, CDN manifest URL, Gemini model fallback list).
  - `services/locationService.ts`: GPS + compass heading, sensor degradation (> 25 m or uncalibrated compass), 3-tier speed spike filter + EMA, 50 m / 5 min spatial cache (60 s Overpass-only retry after outage), and `Promise.allSettled` calls to Nominatim reverse geocoding, Zh-Wiki GeoSearch + batched `fetchWikiExtracts()` intro summaries, Open-Meteo weather, and Overpass QL (`historic`, `tourism`, `place_of_worship`, `arts_centre`, `theatre`, parks/markets, transit/fuel/hospitals with `out center;`), merged with offline datasets.
  - `services/localAttractionService.ts`: Offline lookup against `assets/data/attractions.json` (30,121 cultural/park/market POIs across all 20 Taiwan main-island & offshore regions) with hot-swap setter (`setOfflineAttractions`).
  - `services/localPoiService.ts`: Offline lookup against `assets/data/pois.json` (16,813 convenience/fuel/hospital/transit POIs across Taiwan & offshore islands) with hot-swap setter (`setOfflinePois`).
  - `services/dataUpdateService.ts`: OTA CDN sync against `assets/data/data_version.json` with 512 KB chunked `AsyncStorage` persistence (safe under Android SQLite CursorWindow limits), live status callbacks (`checking`/`downloading`/`updated`/`up_to_date`/`error`), and `expo-notifications` local alerts.
  - `services/guideContextService.ts`: Offline 2026–2027 Taiwan holiday detection (`isTaiwanHolidayOrWeekend`) and regional tour context classification (`evaluateGuideContext`).
  - `services/memoryService.ts`: Shared `haversineDistanceM` spatial calculation (plus legacy AsyncStorage narration memory helpers).
  - `services/geminiService.ts`: Structured 4-bullet tour-guide prompt builder (incorporating Wiki extracts, `guideContext`, cultural POIs, living supplies, and silent 30-min `recentLandmarks` anti-repeat filter) with 404 model fallback (`gemini-3.5-flash-lite` -> `gemini-3-flash-preview` -> `gemini-2.5-flash-lite`).
  - `services/speechService.ts`: `expo-audio` Audio Ducking + `expo-speech` (`zh-TW`).
  - `services/geofenceService.ts`: `expo-task-manager` background geofencing + `expo-notifications` (`PLAY_NOW` action, 6h cooldown), prioritizing offline cultural attractions and transit hubs before Wiki GeoSearch fallback.
- Automated unit tests live in `services/__tests__/` (`dataUpdateService.test.ts`, `guideContextService.test.ts`, `locationService.test.ts` via Vitest) and `scripts/test_etl_osm_data.py` (`unittest`).
- Native shortcuts config plugin: `plugins/withNativeShortcuts.js` (generates iOS `NarrateLocationIntent.swift` and Android `GeoVoiceTileService.kt`).
- Data pipeline: `scripts/etl_osm_data.py` supports `--mode osm-attractions`, `--mode osm-pois`, and `--mode all` across all 20 Taiwan/offshore regions and updates `assets/data/data_version.json`, automated monthly via `.github/workflows/monthly-update.yml`.

## Commands

```bash
npx expo install <package>  # ALWAYS use instead of npm install for Expo SDK-compatible versions
npm run typecheck           # Run tsc --noEmit (must pass before finishing any TS change)
npm test                    # Run Vitest unit tests in services/__tests__/
npm run test:py             # Run Python OSM ETL unittest suite
npx expo-doctor             # Diagnose dependency and config schema issues
npm run build:apk           # Bump patch version + versionCode, verify, and build versioned Release APK
```

## Release APK Versioning & Build Policy (Windows)

- **Mandatory versioning on every Release APK**: Every Release APK build MUST increment `expo.version` and `expo.android.versionCode` in `app.json`, keep `package.json` (`version`) and `android/app/build.gradle` (`versionCode` / `versionName`) synchronized, and output a versioned APK copy (`android/app/build/outputs/apk/release/GeoVoice-v<version>-b<versionCode>.apk`).
- Use `scripts/build_release_apk.ps1` (`npm run build:apk`, or `-Bump minor` / `-Bump major` for feature/breaking releases) rather than calling `gradlew.bat assembleRelease` manually so versioning, pre-flight `tsc`/tests, `.env` loading, and `ANDROID_HOME` / `JAVA_HOME` (`C:\Program Files\Android\Android Studio\jbr`) are always applied consistently.
- `android/` is generated by `expo prebuild` and gitignored. Re-run `npx expo prebuild` (or pass `-Prebuild`) only when native config in `app.json` or `plugins/withNativeShortcuts.js` changes.

## GitHub Release & Sync Policy

- After completing feature updates, maintenance file updates (`AGENTS.md`, `README.md`, `CHANGELOG.md`), verification (`typecheck`, Vitest, Python tests), and a versioned Release APK build (`npm run build:apk`), review `git status` carefully (never stage `.env`, keystores, or build outputs) and push clean commits to `origin main` so source code and `assets/data/*` stay synchronized with the jsDelivr OTA data feed.
