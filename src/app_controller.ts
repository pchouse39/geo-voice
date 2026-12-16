import { App as CapApp } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import { categoryLabel, formatDistance, resolveOfflineTownship } from "./geo.js";
import { buildOfflineGuide } from "./guide_engine.js";
import { exportBookmarksJson, importBookmarksJson, openExternalMap } from "./native/backup.js";
import {
  findNearbyPlaces,
  getDatabaseStats,
  listBookmarks,
  loadAllTownships,
  openOfflineDatabase,
  searchPlacesOffline,
  setSetting,
  toggleBookmark,
  updateBookmarkNote,
} from "./native/db.js";
import { getCurrentGpsPosition } from "./native/location.js";
import { isOfflineSpeaking, speakOfflineText, stopOfflineSpeech } from "./native/tts.js";
import { syncLocalAreaOverpass, syncStaticDatabase } from "./native/updater.js";
import type {
  AutoSyncMode,
  BookmarkRecord,
  DbDatabase,
  PlaceCategory,
  PlaceRecord,
  TownshipRecord,
  UpdateProgress,
} from "./types.js";
import { APP_VERSION } from "./version.js";

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
}

export async function bootstrapGeoVoiceApp(): Promise<void> {
  const db: DbDatabase = await openOfflineDatabase();
  const townships: TownshipRecord[] = await loadAllTownships(db);

  let activeTab: "explore" | "search" | "library" = "explore";
  let currentRadiusM = 500;
  let currentLat: number | null = null;
  let currentLng: number | null = null;
  let lastTtsScript = "";
  let isSpeaking = false;
  let isLocating = false;
  let searchCategory: PlaceCategory | "all" = "all";
  let savedKeySet = new Set<string>();

  const footerVersion = byId<HTMLElement>("footer-version");
  footerVersion.textContent = `v${APP_VERSION}`;

  const toastEl = byId<HTMLElement>("global-toast");
  let toastTimer: ReturnType<typeof setTimeout> | null = null;
  const showToast = (msg: string) => {
    toastEl.textContent = msg;
    toastEl.classList.remove("hidden");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.add("hidden"), 3800);
  };

  async function refreshBookmarkKeys() {
    const bookmarks = await listBookmarks(db);
    savedKeySet = new Set(bookmarks.map((b) => b.place_key));
    renderBookmarks(bookmarks);
  }

  function renderPlaceCard(place: PlaceRecord): HTMLElement {
    const item = document.createElement("div");
    item.className = "place-item";

    const top = document.createElement("div");
    top.className = "place-top";

    const nameEl = document.createElement("span");
    nameEl.className = "place-name";
    nameEl.textContent = place.name;

    const distEl = document.createElement("span");
    distEl.className = "place-dist";
    distEl.textContent =
      typeof place.distanceM === "number" ? formatDistance(place.distanceM) : place.city || "";

    top.append(nameEl, distEl);

    const meta = document.createElement("div");
    meta.className = "place-meta";
    const locLabel = [place.city, place.district, place.address].filter(Boolean).join(" ");
    meta.textContent = `${categoryLabel(place.category)}${locLabel ? ` · ${locLabel}` : ""}`;

    const actions = document.createElement("div");
    actions.className = "place-actions";

    const isSaved = savedKeySet.has(place.place_key);
    const saveBtn = document.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = isSaved ? "mini-btn saved" : "mini-btn";
    saveBtn.textContent = isSaved ? "已收藏" : "收藏";
    saveBtn.addEventListener("click", async () => {
      const nowSaved = await toggleBookmark(db, place);
      await refreshBookmarkKeys();
      saveBtn.className = nowSaved ? "mini-btn saved" : "mini-btn";
      saveBtn.textContent = nowSaved ? "已收藏" : "收藏";
      showToast(nowSaved ? `已收藏 ${place.name}` : `已取消收藏 ${place.name}`);
    });

    const mapBtn = document.createElement("button");
    mapBtn.type = "button";
    mapBtn.className = "mini-btn";
    mapBtn.textContent = "地圖導航";
    mapBtn.addEventListener("click", () => openExternalMap(place));

    actions.append(saveBtn, mapBtn);
    item.append(top, meta, actions);
    return item;
  }

  function renderBookmarks(bookmarks: BookmarkRecord[]) {
    const countEl = byId<HTMLElement>("bookmark-count");
    const listEl = byId<HTMLElement>("bookmark-list");
    countEl.textContent = `${bookmarks.length} 筆`;
    listEl.replaceChildren();

    if (!bookmarks.length) {
      const empty = document.createElement("p");
      empty.className = "muted-text";
      empty.textContent = "尚未收藏任何景點。可於探索或搜尋頁點擊「收藏」。";
      listEl.appendChild(empty);
      return;
    }

    for (const b of bookmarks) {
      const card = document.createElement("div");
      card.className = "place-item";

      const top = document.createElement("div");
      top.className = "place-top";
      const nameEl = document.createElement("span");
      nameEl.className = "place-name";
      nameEl.textContent = b.place_name;
      const locEl = document.createElement("span");
      locEl.className = "place-meta";
      locEl.textContent = `${categoryLabel(b.category)} · ${b.city}${b.district}`;
      top.append(nameEl, locEl);

      const noteInput = document.createElement("input");
      noteInput.type = "text";
      noteInput.className = "note-input";
      noteInput.placeholder = "輸入個人離線導覽筆記...";
      noteInput.value = b.note || "";
      noteInput.addEventListener("change", async () => {
        await updateBookmarkNote(db, b.place_key, noteInput.value);
        showToast("已儲存筆記");
      });

      const actions = document.createElement("div");
      actions.className = "place-actions";

      const mapBtn = document.createElement("button");
      mapBtn.type = "button";
      mapBtn.className = "mini-btn";
      mapBtn.textContent = "開啟地圖";
      mapBtn.addEventListener("click", () =>
        openExternalMap({ lat: b.lat, lng: b.lng, name: b.place_name })
      );

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "mini-btn";
      delBtn.textContent = "移除";
      delBtn.addEventListener("click", async () => {
        await toggleBookmark(db, {
          place_key: b.place_key,
          name: b.place_name,
          category: b.category,
          city: b.city,
          district: b.district,
          address: "",
          summary: "",
          lat: b.lat,
          lng: b.lng,
          source: "bookmark",
          updated_at: b.created_at,
        });
        await refreshBookmarkKeys();
      });

      actions.append(mapBtn, delBtn);
      card.append(top, noteInput, actions);
      listEl.appendChild(card);
    }
  }

  async function refreshExploreView() {
    if (currentLat === null || currentLng === null) return;
    const places = await findNearbyPlaces(db, currentLat, currentLng, currentRadiusM, "all", 50);
    const township = resolveOfflineTownship(currentLat, currentLng, townships);
    const guide = buildOfflineGuide({
      township,
      places,
      radiusM: currentRadiusM,
    });

    const btnTitle = byId<HTMLElement>("explore-btn-title");
    btnTitle.textContent = guide.areaLabel;

    const banner = byId<HTMLElement>("guide-banner");
    banner.className = `guide-banner ${guide.atmosphereTone}`;
    byId<HTMLElement>("guide-vibe").textContent = guide.districtVibe;
    byId<HTMLElement>("guide-walk-badge").textContent = guide.walkBadge;
    byId<HTMLElement>("guide-calendar").textContent = `${guide.calendarLabel} · ${places.length} 筆離線點位`;

    const bulletsWrap = byId<HTMLElement>("guide-bullets");
    bulletsWrap.replaceChildren();
    for (const b of guide.bullets) {
      const idx = b.indexOf("：");
      const card = document.createElement("div");
      card.className = "bullet-card";
      if (idx > 0) {
        const lbl = document.createElement("div");
        lbl.className = "bullet-label";
        lbl.textContent = b.slice(0, idx);
        const body = document.createElement("div");
        body.className = "bullet-body";
        body.textContent = b.slice(idx + 1);
        card.append(lbl, body);
      } else {
        card.textContent = b;
      }
      bulletsWrap.appendChild(card);
    }

    lastTtsScript = guide.ttsScript;
    byId<HTMLButtonElement>("btn-tts-toggle").disabled = !lastTtsScript;

    byId<HTMLElement>("nearby-count").textContent = `${places.length} 筆`;
    const listWrap = byId<HTMLElement>("nearby-list");
    listWrap.replaceChildren();
    if (!places.length) {
      const empty = document.createElement("p");
      empty.className = "muted-text";
      empty.textContent = "目前半徑內無離線紀錄，可切換為 1 km / 3 km 或點擊「補抓本區」。";
      listWrap.appendChild(empty);
      return;
    }
    for (const p of places.slice(0, 35)) {
      listWrap.appendChild(renderPlaceCard(p));
    }
  }

  async function runExploreGps() {
    if (isLocating) return;
    isLocating = true;
    const startBtn = byId<HTMLButtonElement>("btn-explore-start");
    const btnTitle = byId<HTMLElement>("explore-btn-title");
    const btnSub = byId<HTMLElement>("explore-btn-sub");
    startBtn.classList.add("loading");
    btnTitle.textContent = "GPS 比對中...";
    btnSub.textContent = "正在檢索手機 SQLite 離線資料庫";

    try {
      const pos = await getCurrentGpsPosition(db);
      currentLat = pos.lat;
      currentLng = pos.lng;
      await setSetting(db, "last_lat", String(pos.lat));
      await setSetting(db, "last_lng", String(pos.lng));

      await refreshExploreView();
      const accTxt = pos.accuracyM !== null ? `±${pos.accuracyM}m` : pos.source === "cached" ? "快取座標" : "預設座標";
      btnSub.textContent = `點擊重新比對（${accTxt}）`;
    } catch (err) {
      btnTitle.textContent = "啟動探索";
      btnSub.textContent = err instanceof Error ? err.message : "定位失敗";
    } finally {
      startBtn.classList.remove("loading");
      isLocating = false;
    }
  }

  async function runOfflineSearch() {
    const keyword = byId<HTMLInputElement>("search-input").value;
    const results = await searchPlacesOffline(db, {
      keyword,
      category: searchCategory,
      lat: currentLat,
      lng: currentLng,
      limit: 60,
    });

    const meta = byId<HTMLElement>("search-meta");
    meta.textContent =
      currentLat !== null
        ? `離線找到 ${results.length} 筆（依目前 GPS 距離排序）`
        : `離線找到 ${results.length} 筆（可點擊「GPS 排序」計算距離）`;

    const listWrap = byId<HTMLElement>("search-list");
    listWrap.replaceChildren();
    if (!results.length) {
      const empty = document.createElement("p");
      empty.className = "muted-text";
      empty.textContent = "查無符合之離線資料。";
      listWrap.appendChild(empty);
      return;
    }
    for (const r of results) {
      listWrap.appendChild(renderPlaceCard(r));
    }
  }

  async function refreshLibraryStats() {
    const stats = await getDatabaseStats(db);
    byId<HTMLElement>("db-version-badge").textContent = `v${stats.dataVersion}`;
    byId<HTMLElement>("db-stats-text").textContent =
      `總計 ${stats.totalPlaces} 筆（文化 ${stats.byCategory.culture ?? 0}｜公園 ${stats.byCategory.park ?? 0}｜市場 ${stats.byCategory.market ?? 0}｜車站 ${stats.byCategory.transit ?? 0}｜超商 ${stats.byCategory.convenience ?? 0}｜加油 ${stats.byCategory.fuel ?? 0}｜醫院 ${stats.byCategory.hospital ?? 0}）`;
    byId<HTMLSelectElement>("auto-sync-select").value = stats.autoSyncMode;
    await refreshBookmarkKeys();
  }

  const handleUpdateProgress = async (p: UpdateProgress) => {
    const msgEl = byId<HTMLElement>("sync-status-msg");
    msgEl.classList.remove("hidden");
    msgEl.textContent = p.message;
    showToast(p.message);
    if (p.phase === "updated") {
      await refreshLibraryStats();
      if (currentLat !== null) await refreshExploreView();
    }
  };

  // 綁定 UI 事件（嚴格 CSP，零 inline onclick）
  byId<HTMLButtonElement>("btn-explore-start").addEventListener("click", () => {
    runExploreGps();
  });

  document.querySelectorAll<HTMLButtonElement>("#radius-pills .pill").forEach((btn) => {
    btn.addEventListener("click", async () => {
      document.querySelectorAll("#radius-pills .pill").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      currentRadiusM = Number(btn.dataset.radius) || 500;
      await refreshExploreView();
    });
  });

  const ttsBtn = byId<HTMLButtonElement>("btn-tts-toggle");
  ttsBtn.addEventListener("click", async () => {
    const active = isSpeaking || (await isOfflineSpeaking());
    if (active) {
      await stopOfflineSpeech();
      isSpeaking = false;
      ttsBtn.classList.remove("speaking");
      ttsBtn.textContent = "語音朗讀";
      return;
    }
    if (!lastTtsScript) return;
    isSpeaking = true;
    ttsBtn.classList.add("speaking");
    ttsBtn.textContent = "停止語音";
    await speakOfflineText(lastTtsScript);
  });

  const triggerLocalOverpass = async () => {
    if (currentLat === null || currentLng === null) {
      const pos = await getCurrentGpsPosition(db);
      currentLat = pos.lat;
      currentLng = pos.lng;
    }
    await syncLocalAreaOverpass(db, currentLat, currentLng, 3000, handleUpdateProgress);
  };

  byId<HTMLButtonElement>("btn-local-overpass").addEventListener("click", triggerLocalOverpass);
  byId<HTMLButtonElement>("btn-sync-local-lib").addEventListener("click", triggerLocalOverpass);
  byId<HTMLButtonElement>("btn-sync-static").addEventListener("click", async () => {
    await syncStaticDatabase(db, { manual: true, onProgress: handleUpdateProgress });
  });

  byId<HTMLSelectElement>("auto-sync-select").addEventListener("change", async (ev) => {
    const mode = (ev.target as HTMLSelectElement).value as AutoSyncMode;
    await setSetting(db, "auto_sync_mode", mode);
    showToast("已更新自動同步設定");
  });

  let searchTimer: ReturnType<typeof setTimeout> | null = null;
  byId<HTMLInputElement>("search-input").addEventListener("input", () => {
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(runOfflineSearch, 180);
  });

  document.querySelectorAll<HTMLButtonElement>("#search-cat-pills .pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#search-cat-pills .pill").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      searchCategory = (btn.dataset.cat as PlaceCategory | "all") || "all";
      runOfflineSearch();
    });
  });

  byId<HTMLButtonElement>("btn-search-gps").addEventListener("click", async () => {
    const pos = await getCurrentGpsPosition(db);
    currentLat = pos.lat;
    currentLng = pos.lng;
    await runOfflineSearch();
    showToast("已依目前 GPS 座標排序");
  });

  byId<HTMLButtonElement>("btn-export-bookmarks").addEventListener("click", async () => {
    const res = await exportBookmarksJson(db);
    showToast(`已匯出 ${res.count} 筆收藏（${res.filename}）`);
  });

  byId<HTMLInputElement>("input-import-bookmarks").addEventListener("change", async (ev) => {
    const file = (ev.target as HTMLInputElement).files?.[0];
    if (!file) return;
    const text = await file.text();
    const count = await importBookmarksJson(db, text);
    await refreshLibraryStats();
    showToast(`已匯入 ${count} 筆收藏`);
  });

  document.querySelectorAll<HTMLButtonElement>(".bottom-nav .nav-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const target = btn.dataset.tab as typeof activeTab;
      activeTab = target;
      document.querySelectorAll(".bottom-nav .nav-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
      byId<HTMLElement>(`tab-${target}`).classList.add("active");

      if (target === "search") await runOfflineSearch();
      if (target === "library") await refreshLibraryStats();
    });
  });

  // Android 硬體返回鍵處理
  if (Capacitor.isNativePlatform()) {
    CapApp.addListener("backButton", () => {
      if (activeTab !== "explore") {
        document.querySelector<HTMLButtonElement>('.nav-btn[data-tab="explore"]')?.click();
      } else {
        CapApp.exitApp();
      }
    });
  }

  await refreshLibraryStats();

  // 背景自動檢查（僅在符合 Wi-Fi ＋ 7 天冷卻條件時才觸發）
  syncStaticDatabase(db, {
    manual: false,
    onProgress: (p) => {
      if (p.phase === "updated") handleUpdateProgress(p);
    },
  }).catch(() => undefined);
}
