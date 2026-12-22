import { resolveOfflineTownship } from "../geo.js";
import { buildOfflineGuide } from "../guide_engine.js";
import { findNearbyPlaces, setSetting } from "../native/db.js";
import { getCurrentGpsPosition } from "../native/location.js";
import { isOfflineSpeaking, speakOfflineText, stopOfflineSpeech } from "../native/tts.js";
import {
  countPlaceNames,
  deduplicatePlaces,
  isDuplicateInList,
  isGenericPlaceName,
  resolveReferenceLandmark,
} from "../place_display.js";
import type { AppRuntimeState } from "../state.js";
import { themeModeLabel } from "../theme.js";
import type { ThemeMode } from "../types.js";
import { byId, showToast } from "./dom.js";
import { createIcon } from "./icons.js";
import { createPlaceCardElement } from "./place_card.js";

let exploreRenderSeq = 0;

export function updateThemeButtonLabel(mode: ThemeMode): void {
  const btn = byId<HTMLButtonElement>("btn-theme-toggle");
  btn.title = `日夜風格：${themeModeLabel(mode)}（點擊切換）`;
  btn.setAttribute("aria-label", btn.title);
  btn.replaceChildren(createIcon("sun-moon", 20));
}

function updateRadiusSegmentedUi(radiusM: number): void {
  document.querySelectorAll<HTMLButtonElement>("#radius-pills .seg-btn").forEach((btn) => {
    const r = Number(btn.dataset.radius) || 500;
    const active = r === radiusM;
    btn.classList.toggle("active", active);
    const label = document.createElement("span");
    label.textContent = r >= 1000 ? `${r / 1000} km` : `${r} m`;
    if (active) {
      btn.replaceChildren(createIcon("check", 14), label);
    } else {
      btn.replaceChildren(label);
    }
  });
}

export function setTtsButtonState(
  speaking: boolean,
  enabled: boolean,
  activeTab: string = "explore",
  areaLabel?: string
): void {
  const ttsBtn = byId<HTMLButtonElement>("btn-tts-toggle");
  const player = byId<HTMLElement>("tts-mini-player");
  const fab = byId<HTMLButtonElement>("btn-explore-start");
  ttsBtn.disabled = !enabled;

  const label = document.createElement("span");
  if (speaking) {
    ttsBtn.classList.add("speaking");
    label.textContent = "停止";
    ttsBtn.replaceChildren(createIcon("stop", 14), label);
    byId<HTMLElement>("tts-mini-title").textContent = areaLabel || "正在朗讀導覽";
    byId<HTMLElement>("tts-mini-sub").textContent = "Android 離線語音播報中";
  } else {
    ttsBtn.classList.remove("speaking");
    label.textContent = "語音朗讀";
    ttsBtn.replaceChildren(createIcon("speaker", 14), label);
    byId<HTMLElement>("tts-mini-title").textContent = areaLabel || "已備妥離線導覽腳本";
    byId<HTMLElement>("tts-mini-sub").textContent = "點擊右側按需啟動語音";
  }

  const showPlayer = enabled && (activeTab === "explore" || speaking);
  player.classList.toggle("hidden", !showPlayer);
  fab.classList.toggle("raised", showPlayer && activeTab === "explore");
}

export function syncExploreChromeVisibility(state: AppRuntimeState): void {
  const isExplore = state.activeTab === "explore";
  const fab = byId<HTMLButtonElement>("btn-explore-start");
  fab.classList.toggle("hidden", !isExplore);
  const titleText = byId<HTMLElement>("explore-btn-title").textContent || undefined;
  setTtsButtonState(
    state.isSpeaking,
    Boolean(state.lastTtsScript),
    state.activeTab,
    titleText === "GeoVoice" ? undefined : titleText
  );
}

export async function renderExploreView(
  state: AppRuntimeState,
  onBookmarkChanged?: () => void
): Promise<void> {
  if (state.currentLat === null || state.currentLng === null) return;
  const reqSeq = ++exploreRenderSeq;
  const lat = state.currentLat;
  const lng = state.currentLng;
  const radiusM = state.currentRadiusM;

  const rawPlaces = await findNearbyPlaces(state.db, lat, lng, radiusM, "all", 80);
  if (reqSeq !== exploreRenderSeq) return;
  const places = deduplicatePlaces(rawPlaces).slice(0, 50);

  const township = resolveOfflineTownship(lat, lng, state.townships);
  const guide = buildOfflineGuide({
    township,
    places,
    radiusM,
  });

  byId<HTMLElement>("explore-btn-title").textContent = guide.areaLabel;

  const banner = byId<HTMLElement>("guide-banner");
  banner.className = `guide-banner ${guide.atmosphereTone}`;
  byId<HTMLElement>("guide-vibe").textContent = guide.districtVibe;
  byId<HTMLElement>("guide-walk-badge").textContent = guide.walkBadge;
  byId<HTMLElement>("guide-calendar").textContent = `${guide.calendarLabel} · ${places.length} 筆離線點位`;

  const bulletsWrap = byId<HTMLElement>("guide-bullets");
  const bulletsFrag = document.createDocumentFragment();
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
    bulletsFrag.appendChild(card);
  }
  bulletsWrap.replaceChildren(bulletsFrag);

  state.lastTtsScript = guide.ttsScript;
  setTtsButtonState(state.isSpeaking, Boolean(state.lastTtsScript), state.activeTab, guide.areaLabel);

  byId<HTMLElement>("nearby-count").textContent = `${places.length} 筆`;
  const listWrap = byId<HTMLElement>("nearby-list");

  if (!places.length) {
    const empty = document.createElement("p");
    empty.className = "muted-text empty-hint";
    empty.textContent = "目前半徑內無離線紀錄，可切換為 1 km / 3 km 或點擊右上選單「補抓此區」。";
    listWrap.replaceChildren(empty);
    return;
  }

  const visiblePlaces = places.slice(0, 35);
  const nameCounts = countPlaceNames(visiblePlaces);
  const listFrag = document.createDocumentFragment();
  for (const p of visiblePlaces) {
    const isDup = isDuplicateInList(p, nameCounts);
    const needsLandmark = (isDup || isGenericPlaceName(p.name)) && !p.branch && !p.address;
    const landmark = needsLandmark ? resolveReferenceLandmark(p, places, 600) : null;
    listFrag.appendChild(
      createPlaceCardElement(p, state, onBookmarkChanged, {
        refLat: lat,
        refLng: lng,
        isDuplicate: isDup,
        landmark,
      })
    );
  }
  listWrap.replaceChildren(listFrag);
}

export async function runExploreGps(
  state: AppRuntimeState,
  onBookmarkChanged?: () => void
): Promise<void> {
  if (state.isLocating) return;
  state.isLocating = true;

  const fab = byId<HTMLButtonElement>("btn-explore-start");
  const fabLabel = byId<HTMLElement>("explore-fab-label");
  const btnSub = byId<HTMLElement>("explore-btn-sub");
  fab.classList.add("loading");
  fabLabel.textContent = "比對中...";
  btnSub.textContent = "正在檢索手機 SQLite 離線資料庫";

  try {
    const pos = await getCurrentGpsPosition(state.db);
    state.currentLat = pos.lat;
    state.currentLng = pos.lng;
    await Promise.all([
      setSetting(state.db, "last_lat", String(pos.lat)),
      setSetting(state.db, "last_lng", String(pos.lng)),
    ]);

    await renderExploreView(state, onBookmarkChanged);
    const accTxt =
      pos.accuracyM !== null
        ? `±${pos.accuracyM}m`
        : pos.source === "cached"
          ? "快取座標"
          : "預設座標";
    btnSub.textContent = `離線資料庫比對完成（${accTxt}）`;
    fabLabel.textContent = "重新定位";
  } catch (err) {
    fabLabel.textContent = "定位探索";
    btnSub.textContent = err instanceof Error ? err.message : "定位失敗";
  } finally {
    fab.classList.remove("loading");
    state.isLocating = false;
  }
}

export function initExploreView(
  state: AppRuntimeState,
  onTriggerLocalOverpass: () => Promise<void>,
  onTriggerStaticSync: () => Promise<void>,
  onBookmarkChanged: () => void,
  onCycleTheme: () => Promise<void>
): void {
  byId<HTMLElement>("explore-fab-icon").replaceChildren(createIcon("locate", 20));
  const menuBtn = byId<HTMLButtonElement>("btn-explore-menu");
  menuBtn.replaceChildren(createIcon("more-vert", 20));
  updateRadiusSegmentedUi(state.currentRadiusM);

  const setSheetItem = (id: string, icon: Parameters<typeof createIcon>[0], text: string) => {
    const el = byId<HTMLElement>(id);
    const lbl = document.createElement("span");
    lbl.textContent = text;
    el.replaceChildren(createIcon(icon, 18), lbl);
  };
  setSheetItem("sheet-explore-overpass", "sync", "補抓此區 3 km（Overpass）");
  setSheetItem("sheet-explore-static", "database", "檢查全台圖資更新");
  setSheetItem("sheet-explore-relocate", "locate", "重新定位並比對");

  const menuSheet = byId<HTMLDialogElement>("explore-menu-sheet");
  menuBtn.addEventListener("click", () => menuSheet.showModal());

  byId<HTMLButtonElement>("sheet-explore-overpass").addEventListener("click", () => {
    menuSheet.close();
    onTriggerLocalOverpass().catch((err) => {
      showToast(err instanceof Error ? err.message : "補抓本區失敗");
    });
  });

  byId<HTMLButtonElement>("sheet-explore-static").addEventListener("click", () => {
    menuSheet.close();
    onTriggerStaticSync().catch((err) => {
      showToast(err instanceof Error ? err.message : "更新檢查失敗");
    });
  });

  byId<HTMLButtonElement>("sheet-explore-relocate").addEventListener("click", () => {
    menuSheet.close();
    runExploreGps(state, onBookmarkChanged).catch((err) => {
      showToast(err instanceof Error ? err.message : "探索失敗");
    });
  });

  byId<HTMLButtonElement>("btn-explore-start").addEventListener("click", () => {
    runExploreGps(state, onBookmarkChanged).catch((err) => {
      showToast(err instanceof Error ? err.message : "探索失敗");
    });
  });

  document.querySelectorAll<HTMLButtonElement>("#radius-pills .seg-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      state.currentRadiusM = Number(btn.dataset.radius) || 500;
      updateRadiusSegmentedUi(state.currentRadiusM);
      try {
        await renderExploreView(state, onBookmarkChanged);
      } catch (err) {
        showToast(err instanceof Error ? err.message : "查詢失敗");
      }
    });
  });

  byId<HTMLButtonElement>("btn-tts-toggle").addEventListener("click", async () => {
    const titleText = byId<HTMLElement>("explore-btn-title").textContent || undefined;
    try {
      const active = state.isSpeaking || (await isOfflineSpeaking());
      if (active) {
        await stopOfflineSpeech();
        state.isSpeaking = false;
        setTtsButtonState(false, Boolean(state.lastTtsScript), state.activeTab, titleText);
        return;
      }
      if (!state.lastTtsScript) return;
      state.isSpeaking = true;
      setTtsButtonState(true, true, state.activeTab, titleText);
      await speakOfflineText(state.lastTtsScript);
    } catch {
      state.isSpeaking = false;
      setTtsButtonState(false, Boolean(state.lastTtsScript), state.activeTab, titleText);
      showToast("語音播報失敗，請確認裝置已安裝中文語音包");
    }
  });

  byId<HTMLButtonElement>("btn-theme-toggle").addEventListener("click", () => {
    onCycleTheme().catch((err) => {
      showToast(err instanceof Error ? err.message : "切換風格失敗");
    });
  });
}
