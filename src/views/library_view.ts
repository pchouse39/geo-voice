import { categoryLabel } from "../geo.js";
import { exportBookmarksJson, importBookmarksJson, openExternalMap } from "../native/backup.js";
import { getDatabaseStats, setSetting, toggleBookmark, updateBookmarkNote } from "../native/db.js";
import { syncStaticDatabase } from "../native/updater.js";
import { refreshBookmarksInState, type AppRuntimeState } from "../state.js";
import type { AutoSyncMode, BookmarkRecord, ThemeMode, UpdateProgress } from "../types.js";
import { byId, showToast } from "./dom.js";

function renderBookmarkCards(
  bookmarks: BookmarkRecord[],
  state: AppRuntimeState,
  onBookmarkChanged: () => void
): void {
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
      await updateBookmarkNote(state.db, b.place_key, noteInput.value);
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
      await toggleBookmark(state.db, {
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
      await renderLibraryView(state, onBookmarkChanged);
      onBookmarkChanged();
    });

    actions.append(mapBtn, delBtn);
    card.append(top, noteInput, actions);
    listEl.appendChild(card);
  }
}

export async function renderLibraryView(
  state: AppRuntimeState,
  onBookmarkChanged: () => void
): Promise<void> {
  const stats = await getDatabaseStats(state.db);
  byId<HTMLElement>("db-version-badge").textContent = `v${stats.dataVersion}`;
  byId<HTMLElement>("db-stats-text").textContent =
    `總計 ${stats.totalPlaces} 筆（文化 ${stats.byCategory.culture ?? 0}｜公園 ${stats.byCategory.park ?? 0}｜市場 ${stats.byCategory.market ?? 0}｜車站 ${stats.byCategory.transit ?? 0}｜超商 ${stats.byCategory.convenience ?? 0}｜加油 ${stats.byCategory.fuel ?? 0}｜醫院 ${stats.byCategory.hospital ?? 0}）`;
  byId<HTMLSelectElement>("theme-mode-select").value = stats.themeMode;
  byId<HTMLSelectElement>("auto-sync-select").value = stats.autoSyncMode;
  const bookmarks = await refreshBookmarksInState(state);
  renderBookmarkCards(bookmarks, state, onBookmarkChanged);
}

export function initLibraryView(
  state: AppRuntimeState,
  onTriggerLocalOverpass: () => Promise<void>,
  onUpdateProgress: (p: UpdateProgress) => Promise<void>,
  onBookmarkChanged: () => void,
  onSelectTheme: (mode: ThemeMode) => Promise<void>
): void {
  byId<HTMLButtonElement>("btn-sync-local-lib").addEventListener("click", onTriggerLocalOverpass);
  byId<HTMLButtonElement>("btn-sync-static").addEventListener("click", async () => {
    await syncStaticDatabase(state.db, { manual: true, onProgress: onUpdateProgress });
  });

  byId<HTMLSelectElement>("theme-mode-select").addEventListener("change", async (ev) => {
    const mode = (ev.target as HTMLSelectElement).value as ThemeMode;
    await onSelectTheme(mode);
  });

  byId<HTMLSelectElement>("auto-sync-select").addEventListener("change", async (ev) => {
    const mode = (ev.target as HTMLSelectElement).value as AutoSyncMode;
    await setSetting(state.db, "auto_sync_mode", mode);
    showToast("已更新自動同步設定");
  });

  byId<HTMLButtonElement>("btn-export-bookmarks").addEventListener("click", async () => {
    const res = await exportBookmarksJson(state.db);
    showToast(`已匯出 ${res.count} 筆收藏（${res.filename}）`);
  });

  const handleImportRawJson = async (raw: string) => {
    try {
      const count = await importBookmarksJson(state.db, raw);
      await renderLibraryView(state, onBookmarkChanged);
      onBookmarkChanged();
      showToast(`已匯入 ${count} 筆收藏`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "匯入失敗");
    }
  };

  byId<HTMLInputElement>("input-import-bookmarks").addEventListener("change", async (ev) => {
    const input = ev.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    const text = await file.text();
    input.value = "";
    await handleImportRawJson(text);
  });

  const dialog = byId<HTMLDialogElement>("import-dialog");
  const textarea = byId<HTMLTextAreaElement>("import-json-textarea");

  byId<HTMLButtonElement>("btn-import-paste").addEventListener("click", () => {
    textarea.value = "";
    dialog.showModal();
  });

  byId<HTMLButtonElement>("btn-import-cancel").addEventListener("click", () => {
    dialog.close();
  });

  byId<HTMLButtonElement>("btn-import-confirm").addEventListener("click", async () => {
    const raw = textarea.value.trim();
    if (!raw) {
      showToast("請貼上備份 JSON 內容");
      return;
    }
    dialog.close();
    await handleImportRawJson(raw);
  });
}
