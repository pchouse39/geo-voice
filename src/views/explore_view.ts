import { resolveOfflineTownship } from "../geo.js";
import { buildOfflineGuide } from "../guide_engine.js";
import { findNearbyPlaces, setSetting } from "../native/db.js";
import { getCurrentGpsPosition } from "../native/location.js";
import { isOfflineSpeaking, speakOfflineText, stopOfflineSpeech } from "../native/tts.js";
import type { AppRuntimeState } from "../state.js";
import { themeModeLabel } from "../theme.js";
import type { ThemeMode } from "../types.js";
import { byId } from "./dom.js";
import { createPlaceCardElement } from "./place_card.js";

export function updateThemeButtonLabel(mode: ThemeMode): void {
  byId<HTMLButtonElement>("btn-theme-toggle").textContent = themeModeLabel(mode);
}

export function setTtsButtonState(speaking: boolean, enabled: boolean): void {
  const ttsBtn = byId<HTMLButtonElement>("btn-tts-toggle");
  ttsBtn.disabled = !enabled;
  if (speaking) {
    ttsBtn.classList.add("speaking");
    ttsBtn.textContent = "停止語音";
  } else {
    ttsBtn.classList.remove("speaking");
    ttsBtn.textContent = "語音朗讀";
  }
}

export async function renderExploreView(
  state: AppRuntimeState,
  onBookmarkChanged?: () => void
): Promise<void> {
  if (state.currentLat === null || state.currentLng === null) return;

  const places = await findNearbyPlaces(
    state.db,
    state.currentLat,
    state.currentLng,
    state.currentRadiusM,
    "all",
    50
  );
  const township = resolveOfflineTownship(state.currentLat, state.currentLng, state.townships);
  const guide = buildOfflineGuide({
    township,
    places,
    radiusM: state.currentRadiusM,
  });

  byId<HTMLElement>("explore-btn-title").textContent = guide.areaLabel;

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

  state.lastTtsScript = guide.ttsScript;
  setTtsButtonState(state.isSpeaking, Boolean(state.lastTtsScript));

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
    listWrap.appendChild(createPlaceCardElement(p, state, onBookmarkChanged));
  }
}

export async function runExploreGps(
  state: AppRuntimeState,
  onBookmarkChanged?: () => void
): Promise<void> {
  if (state.isLocating) return;
  state.isLocating = true;

  const startBtn = byId<HTMLButtonElement>("btn-explore-start");
  const btnTitle = byId<HTMLElement>("explore-btn-title");
  const btnSub = byId<HTMLElement>("explore-btn-sub");
  startBtn.classList.add("loading");
  btnTitle.textContent = "GPS 比對中...";
  btnSub.textContent = "正在檢索手機 SQLite 離線資料庫";

  try {
    const pos = await getCurrentGpsPosition(state.db);
    state.currentLat = pos.lat;
    state.currentLng = pos.lng;
    await setSetting(state.db, "last_lat", String(pos.lat));
    await setSetting(state.db, "last_lng", String(pos.lng));

    await renderExploreView(state, onBookmarkChanged);
    const accTxt =
      pos.accuracyM !== null
        ? `±${pos.accuracyM}m`
        : pos.source === "cached"
          ? "快取座標"
          : "預設座標";
    btnSub.textContent = `點擊重新比對（${accTxt}）`;
  } catch (err) {
    btnTitle.textContent = "啟動探索";
    btnSub.textContent = err instanceof Error ? err.message : "定位失敗";
  } finally {
    startBtn.classList.remove("loading");
    state.isLocating = false;
  }
}

export function initExploreView(
  state: AppRuntimeState,
  onTriggerLocalOverpass: () => Promise<void>,
  onBookmarkChanged: () => void,
  onCycleTheme: () => Promise<void>
): void {
  byId<HTMLButtonElement>("btn-explore-start").addEventListener("click", () => {
    runExploreGps(state, onBookmarkChanged);
  });

  document.querySelectorAll<HTMLButtonElement>("#radius-pills .pill").forEach((btn) => {
    btn.addEventListener("click", async () => {
      document.querySelectorAll("#radius-pills .pill").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.currentRadiusM = Number(btn.dataset.radius) || 500;
      await renderExploreView(state, onBookmarkChanged);
    });
  });

  byId<HTMLButtonElement>("btn-tts-toggle").addEventListener("click", async () => {
    const active = state.isSpeaking || (await isOfflineSpeaking());
    if (active) {
      await stopOfflineSpeech();
      state.isSpeaking = false;
      setTtsButtonState(false, Boolean(state.lastTtsScript));
      return;
    }
    if (!state.lastTtsScript) return;
    state.isSpeaking = true;
    setTtsButtonState(true, true);
    try {
      await speakOfflineText(state.lastTtsScript);
    } catch {
      state.isSpeaking = false;
      setTtsButtonState(false, Boolean(state.lastTtsScript));
    }
  });

  byId<HTMLButtonElement>("btn-theme-toggle").addEventListener("click", onCycleTheme);
  byId<HTMLButtonElement>("btn-local-overpass").addEventListener("click", onTriggerLocalOverpass);
}
