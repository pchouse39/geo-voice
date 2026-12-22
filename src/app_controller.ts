import { App as CapApp } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import { getThemeMode, loadAllTownships, openOfflineDatabase, setSetting } from "./native/db.js";
import { getCurrentGpsPosition } from "./native/location.js";
import { onOfflineSpeechFinished } from "./native/tts.js";
import { syncLocalAreaOverpass, syncStaticDatabase } from "./native/updater.js";
import { createAppState, type AppTab } from "./state.js";
import { applyThemeMode, nextThemeMode, themeModeLabel } from "./theme.js";
import type { ThemeMode, UpdateProgress } from "./types.js";
import { APP_VERSION } from "./version.js";
import { byId, closeAnyOpenDialog, showToast } from "./views/dom.js";
import {
  initExploreView,
  renderExploreView,
  setTtsButtonState,
  syncExploreChromeVisibility,
  updateThemeButtonLabel,
} from "./views/explore_view.js";
import { createIcon, type IconName } from "./views/icons.js";
import { initSavedView, renderSavedView } from "./views/saved_view.js";
import { initSearchView, renderSearchView } from "./views/search_view.js";
import {
  initSettingsView,
  renderSettingsView,
  syncThemeSegmentedUi,
} from "./views/settings_view.js";

export async function bootstrapGeoVoiceApp(): Promise<void> {
  const db = await openOfflineDatabase();
  const townships = await loadAllTownships(db);
  const state = createAppState(db, townships);
  state.themeMode = await getThemeMode(db);
  applyThemeMode(state.themeMode);
  updateThemeButtonLabel(state.themeMode);
  syncThemeSegmentedUi(state.themeMode);

  const setThemeAndPersist = async (mode: ThemeMode) => {
    state.themeMode = mode;
    applyThemeMode(mode);
    updateThemeButtonLabel(mode);
    syncThemeSegmentedUi(mode);
    await setSetting(state.db, "theme_mode", mode);
    showToast(`視覺風格已切換為${themeModeLabel(mode)}`);
  };

  byId<HTMLElement>("footer-version").textContent = `v${APP_VERSION}`;

  const syncVisibleCards = async () => {
    if (state.activeTab === "explore" && state.currentLat !== null) {
      await renderExploreView(state, syncVisibleCards);
    } else if (state.activeTab === "search") {
      await renderSearchView(state, syncVisibleCards);
    } else if (state.activeTab === "saved") {
      await renderSavedView(state, syncVisibleCards);
    } else if (state.activeTab === "settings") {
      await renderSettingsView(state);
    }
  };

  const handleUpdateProgress = async (p: UpdateProgress) => {
    const msgEl = byId<HTMLElement>("sync-status-msg");
    msgEl.classList.remove("hidden");
    msgEl.textContent = p.message;
    showToast(p.message);
    if (p.phase === "updated") {
      await renderSettingsView(state);
      if (state.currentLat !== null) {
        await renderExploreView(state, syncVisibleCards);
      }
    }
  };

  let localOverpassRunning = false;
  const triggerLocalOverpass = async () => {
    if (localOverpassRunning) {
      showToast("本區補抓進行中，請稍候");
      return;
    }
    localOverpassRunning = true;
    try {
      if (state.currentLat === null || state.currentLng === null) {
        const pos = await getCurrentGpsPosition(state.db);
        state.currentLat = pos.lat;
        state.currentLng = pos.lng;
      }
      await syncLocalAreaOverpass(
        state.db,
        state.currentLat,
        state.currentLng,
        3000,
        handleUpdateProgress
      );
    } finally {
      localOverpassRunning = false;
    }
  };

  const triggerStaticSync = async () => {
    await syncStaticDatabase(state.db, { manual: true, onProgress: handleUpdateProgress });
  };

  initExploreView(state, triggerLocalOverpass, triggerStaticSync, syncVisibleCards, async () => {
    await setThemeAndPersist(nextThemeMode(state.themeMode));
  });
  initSearchView(state, syncVisibleCards);
  const backupActions = initSettingsView(
    state,
    triggerLocalOverpass,
    handleUpdateProgress,
    async () => {
      await renderSavedView(state, syncVisibleCards);
    },
    setThemeAndPersist
  );
  initSavedView(
    backupActions.exportBookmarks,
    backupActions.importFromFile,
    backupActions.openPasteDialog
  );

  await onOfflineSpeechFinished(() => {
    state.isSpeaking = false;
    const titleText = byId<HTMLElement>("explore-btn-title").textContent || undefined;
    setTtsButtonState(false, Boolean(state.lastTtsScript), state.activeTab, titleText);
  });

  const tabIcons: Record<AppTab, IconName> = {
    explore: "compass",
    search: "search",
    saved: "library",
    settings: "settings",
  };

  document.querySelectorAll<HTMLButtonElement>(".bottom-nav .nav-btn").forEach((btn) => {
    const target = btn.dataset.tab as AppTab;
    const indicator = btn.querySelector<HTMLElement>(".nav-indicator");
    if (indicator) {
      indicator.replaceChildren(createIcon(tabIcons[target] ?? "compass", 20));
    }
    btn.addEventListener("click", async () => {
      state.activeTab = target;
      document
        .querySelectorAll(".bottom-nav .nav-btn")
        .forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
      byId<HTMLElement>(`tab-${target}`).classList.add("active");
      syncExploreChromeVisibility(state);

      try {
        if (target === "explore" && state.currentLat !== null) {
          await renderExploreView(state, syncVisibleCards);
        } else if (target === "search") {
          await renderSearchView(state, syncVisibleCards);
        } else if (target === "saved") {
          await renderSavedView(state, syncVisibleCards);
        } else if (target === "settings") {
          await renderSettingsView(state);
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : "切換頁面失敗");
      }
    });
  });

  if (Capacitor.isNativePlatform()) {
    CapApp.addListener("backButton", () => {
      if (closeAnyOpenDialog()) return;
      if (state.activeTab !== "explore") {
        document.querySelector<HTMLButtonElement>('.nav-btn[data-tab="explore"]')?.click();
      } else {
        CapApp.exitApp();
      }
    });
  }

  syncExploreChromeVisibility(state);
  await Promise.all([
    renderSavedView(state, syncVisibleCards),
    renderSettingsView(state),
  ]);

  syncStaticDatabase(state.db, {
    manual: false,
    onProgress: (p) => {
      if (p.phase === "updated") {
        handleUpdateProgress(p).catch((err) => {
          console.warn("[sync] handleUpdateProgress failed:", err);
        });
      }
    },
  }).catch((err) => {
    console.warn("[sync] background static sync failed:", err);
  });
}
