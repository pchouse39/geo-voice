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
import { byId, showToast } from "./views/dom.js";
import { createIcon, type IconName } from "./views/icons.js";
import {
  initExploreView,
  renderExploreView,
  setTtsButtonState,
  updateThemeButtonLabel,
} from "./views/explore_view.js";
import { initLibraryView, renderLibraryView } from "./views/library_view.js";
import { initSearchView, renderSearchView } from "./views/search_view.js";

export async function bootstrapGeoVoiceApp(): Promise<void> {
  const db = await openOfflineDatabase();
  const townships = await loadAllTownships(db);
  const state = createAppState(db, townships);
  state.themeMode = await getThemeMode(db);
  applyThemeMode(state.themeMode);
  updateThemeButtonLabel(state.themeMode);

  const setThemeAndPersist = async (mode: ThemeMode) => {
    state.themeMode = mode;
    applyThemeMode(mode);
    updateThemeButtonLabel(mode);
    const selectEl = document.getElementById("theme-mode-select") as HTMLSelectElement | null;
    if (selectEl) selectEl.value = mode;
    await setSetting(state.db, "theme_mode", mode);
    showToast(`視覺風格已切換為${themeModeLabel(mode)}`);
  };

  byId<HTMLElement>("footer-version").textContent = `v${APP_VERSION}`;

  const syncVisibleCards = async () => {
    if (state.activeTab === "explore" && state.currentLat !== null) {
      await renderExploreView(state, syncVisibleCards);
    } else if (state.activeTab === "search") {
      await renderSearchView(state, syncVisibleCards);
    } else if (state.activeTab === "library") {
      await renderLibraryView(state, syncVisibleCards);
    }
  };

  const handleUpdateProgress = async (p: UpdateProgress) => {
    const msgEl = byId<HTMLElement>("sync-status-msg");
    msgEl.classList.remove("hidden");
    msgEl.textContent = p.message;
    showToast(p.message);
    if (p.phase === "updated") {
      await renderLibraryView(state, syncVisibleCards);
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

  initExploreView(state, triggerLocalOverpass, syncVisibleCards, async () => {
    await setThemeAndPersist(nextThemeMode(state.themeMode));
  });
  initSearchView(state, syncVisibleCards);
  initLibraryView(
    state,
    triggerLocalOverpass,
    handleUpdateProgress,
    syncVisibleCards,
    setThemeAndPersist
  );

  await onOfflineSpeechFinished(() => {
    state.isSpeaking = false;
    setTtsButtonState(false, Boolean(state.lastTtsScript));
  });

  const tabIcons: Record<AppTab, IconName> = {
    explore: "compass",
    search: "search",
    library: "library",
  };
  document.querySelectorAll<HTMLButtonElement>(".bottom-nav .nav-btn").forEach((btn) => {
    const tabKey = btn.dataset.tab as AppTab;
    const label = document.createElement("span");
    label.textContent = btn.textContent?.trim() || tabKey;
    btn.replaceChildren(createIcon(tabIcons[tabKey] ?? "compass", 18), label);
    btn.addEventListener("click", async () => {
      const target = btn.dataset.tab as AppTab;
      state.activeTab = target;
      document.querySelectorAll(".bottom-nav .nav-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
      byId<HTMLElement>(`tab-${target}`).classList.add("active");

      try {
        if (target === "explore" && state.currentLat !== null) {
          await renderExploreView(state, syncVisibleCards);
        } else if (target === "search") {
          await renderSearchView(state, syncVisibleCards);
        } else if (target === "library") {
          await renderLibraryView(state, syncVisibleCards);
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : "切換頁面失敗");
      }
    });
  });

  if (Capacitor.isNativePlatform()) {
    CapApp.addListener("backButton", () => {
      const dialog = document.getElementById("import-dialog") as HTMLDialogElement | null;
      if (dialog?.open) {
        dialog.close();
        return;
      }
      if (state.activeTab !== "explore") {
        document.querySelector<HTMLButtonElement>('.nav-btn[data-tab="explore"]')?.click();
      } else {
        CapApp.exitApp();
      }
    });
  }

  await renderLibraryView(state, syncVisibleCards);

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
