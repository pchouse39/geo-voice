import { exportBookmarksJson, importBookmarksJson } from "../native/backup.js";
import { getDatabaseStats, setSetting } from "../native/db.js";
import { syncStaticDatabase } from "../native/updater.js";
import type { AppRuntimeState } from "../state.js";
import type { AutoSyncMode, ThemeMode, UpdateProgress } from "../types.js";
import { byId, showToast } from "./dom.js";
import { createIcon } from "./icons.js";

const SYNC_POLICY_LABELS: Record<AutoSyncMode, string> = {
  wifi: "僅 Wi-Fi 自動檢查（每 7 天）",
  always: "有網路時自動檢查（每 7 天）",
  off: "關閉自動檢查（純手動）",
};

export function syncThemeSegmentedUi(mode: ThemeMode): void {
  document.querySelectorAll<HTMLButtonElement>("#theme-segmented .seg-btn").forEach((btn) => {
    const active = btn.dataset.theme === mode;
    btn.classList.toggle("active", active);
    const labelText =
      btn.dataset.theme === "light" ? "日間" : btn.dataset.theme === "dark" ? "夜間" : "自動";
    const span = document.createElement("span");
    span.textContent = labelText;
    if (active) {
      btn.replaceChildren(createIcon("check", 14), span);
    } else {
      btn.replaceChildren(span);
    }
  });
}

function syncPolicyUi(mode: AutoSyncMode): void {
  byId<HTMLElement>("auto-sync-summary").textContent = SYNC_POLICY_LABELS[mode];
  document
    .querySelectorAll<HTMLButtonElement>("#sync-policy-options .sheet-item")
    .forEach((btn) => {
      const policy = btn.dataset.policy as AutoSyncMode;
      const active = policy === mode;
      btn.classList.toggle("active", active);
      const span = document.createElement("span");
      span.textContent = SYNC_POLICY_LABELS[policy];
      if (active) {
        btn.replaceChildren(createIcon("check", 16), span);
      } else {
        btn.replaceChildren(span);
      }
    });
}

export async function renderSettingsView(state: AppRuntimeState): Promise<void> {
  const stats = await getDatabaseStats(state.db);
  byId<HTMLElement>("db-version-badge").textContent = `v${stats.dataVersion}`;
  byId<HTMLElement>("db-stats-text").textContent =
    `總計 ${stats.totalPlaces} 筆（文化 ${stats.byCategory.culture ?? 0}｜公園 ${stats.byCategory.park ?? 0}｜市場 ${stats.byCategory.market ?? 0}｜車站 ${stats.byCategory.transit ?? 0}｜超商 ${stats.byCategory.convenience ?? 0}｜加油 ${stats.byCategory.fuel ?? 0}｜醫院 ${stats.byCategory.hospital ?? 0}）`;
  syncThemeSegmentedUi(stats.themeMode);
  syncPolicyUi(stats.autoSyncMode);
}

export function initSettingsView(
  state: AppRuntimeState,
  onTriggerLocalOverpass: () => Promise<void>,
  onUpdateProgress: (p: UpdateProgress) => Promise<void>,
  onBookmarkChanged: () => Promise<void>,
  onSelectTheme: (mode: ThemeMode) => Promise<void>
): {
  exportBookmarks: () => Promise<void>;
  importFromFile: (file: File) => Promise<void>;
  openPasteDialog: () => void;
} {
  byId<HTMLElement>("sync-policy-chevron").replaceChildren(createIcon("chevron-right", 18));

  byId<HTMLButtonElement>("btn-sync-local-lib").addEventListener("click", () => {
    onTriggerLocalOverpass().catch((err) => {
      showToast(err instanceof Error ? err.message : "補抓本區失敗");
    });
  });

  byId<HTMLButtonElement>("btn-sync-static").addEventListener("click", async () => {
    try {
      await syncStaticDatabase(state.db, { manual: true, onProgress: onUpdateProgress });
    } catch (err) {
      showToast(err instanceof Error ? err.message : "更新檢查失敗");
    }
  });

  document.querySelectorAll<HTMLButtonElement>("#theme-segmented .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const mode = (btn.dataset.theme as ThemeMode) || "auto";
      onSelectTheme(mode).catch((err) => {
        showToast(err instanceof Error ? err.message : "切換風格失敗");
      });
    });
  });

  const policySheet = byId<HTMLDialogElement>("sync-policy-sheet");
  byId<HTMLButtonElement>("btn-open-sync-policy").addEventListener("click", () => {
    policySheet.showModal();
  });

  document
    .querySelectorAll<HTMLButtonElement>("#sync-policy-options .sheet-item")
    .forEach((btn) => {
      btn.addEventListener("click", async () => {
        const mode = (btn.dataset.policy as AutoSyncMode) || "wifi";
        policySheet.close();
        try {
          await setSetting(state.db, "auto_sync_mode", mode);
          syncPolicyUi(mode);
          showToast("已更新自動同步設定");
        } catch (err) {
          showToast(err instanceof Error ? err.message : "儲存設定失敗");
        }
      });
    });

  const exportBookmarks = async () => {
    const res = await exportBookmarksJson(state.db);
    showToast(`已匯出 ${res.count} 筆收藏（${res.filename}）`);
  };

  const handleImportRawJson = async (raw: string) => {
    try {
      const count = await importBookmarksJson(state.db, raw);
      await renderSettingsView(state);
      await onBookmarkChanged();
      showToast(`已匯入 ${count} 筆收藏`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "匯入失敗");
    }
  };

  const importFromFile = async (file: File) => {
    const text = await file.text();
    await handleImportRawJson(text);
  };

  const dialog = byId<HTMLDialogElement>("import-dialog");
  const textarea = byId<HTMLTextAreaElement>("import-json-textarea");
  const openPasteDialog = () => {
    textarea.value = "";
    dialog.showModal();
  };

  byId<HTMLButtonElement>("btn-export-bookmarks").addEventListener("click", () => {
    exportBookmarks().catch((err) => {
      showToast(err instanceof Error ? err.message : "匯出備份失敗");
    });
  });

  byId<HTMLInputElement>("input-import-bookmarks").addEventListener("change", async (ev) => {
    const input = ev.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    try {
      await importFromFile(file);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "讀取備份檔失敗");
    } finally {
      input.value = "";
    }
  });

  byId<HTMLButtonElement>("btn-import-paste").addEventListener("click", openPasteDialog);
  byId<HTMLButtonElement>("btn-import-cancel").addEventListener("click", () => dialog.close());
  byId<HTMLButtonElement>("btn-import-confirm").addEventListener("click", async () => {
    const raw = textarea.value.trim();
    if (!raw) {
      showToast("請貼上備份 JSON 內容");
      return;
    }
    dialog.close();
    await handleImportRawJson(raw);
  });

  return { exportBookmarks, importFromFile, openPasteDialog };
}
