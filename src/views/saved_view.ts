import { categoryLabel } from "../geo.js";
import { openExternalMap } from "../native/backup.js";
import { restoreBookmark, toggleBookmark, updateBookmarkNote } from "../native/db.js";
import { buildPlaceDisplayText } from "../place_display.js";
import { refreshBookmarksInState, type AppRuntimeState } from "../state.js";
import type { BookmarkRecord } from "../types.js";
import { byId, showSnackbar, showToast } from "./dom.js";
import { createIcon } from "./icons.js";

function renderBookmarkCards(
  bookmarks: BookmarkRecord[],
  state: AppRuntimeState,
  onBookmarkChanged: () => void
): void {
  const countEl = byId<HTMLElement>("bookmark-count");
  const listEl = byId<HTMLElement>("bookmark-list");
  countEl.textContent = `${bookmarks.length} 筆`;

  if (!bookmarks.length) {
    const empty = document.createElement("p");
    empty.className = "muted-text empty-hint";
    empty.textContent = "尚未收藏任何景點。可於探索或搜尋頁點擊「收藏」。";
    listEl.replaceChildren(empty);
    return;
  }

  const frag = document.createDocumentFragment();
  for (const b of bookmarks) {
    const card = document.createElement("div");
    card.className = "place-item";

    const display = buildPlaceDisplayText({
      place_key: b.place_key,
      name: b.place_name,
      branch: b.branch ?? "",
      category: b.category,
      city: b.city,
      district: b.district,
      address: b.address ?? "",
      summary: "",
      lat: b.lat,
      lng: b.lng,
      source: "bookmark",
      updated_at: b.created_at,
    });

    const top = document.createElement("div");
    top.className = "place-top";
    const nameEl = document.createElement("span");
    nameEl.className = "place-name";
    nameEl.textContent = display.title;
    top.appendChild(nameEl);

    const meta = document.createElement("div");
    meta.className = "place-meta";
    const catBadge = document.createElement("span");
    catBadge.className = "cat-badge";
    catBadge.dataset.cat = b.category;
    const catLabel = document.createElement("span");
    catLabel.textContent = categoryLabel(b.category);
    catBadge.append(createIcon(b.category, 13), catLabel);
    meta.appendChild(catBadge);
    if (display.locationText) {
      const areaSpan = document.createElement("span");
      areaSpan.textContent = display.locationText;
      meta.appendChild(areaSpan);
    }

    const noteInput = document.createElement("input");
    noteInput.type = "text";
    noteInput.className = "note-input";
    noteInput.placeholder = "輸入個人離線導覽筆記...";
    noteInput.value = b.note || "";
    let noteTimer: ReturnType<typeof setTimeout> | null = null;
    const persistNote = async (notify: boolean) => {
      if (noteTimer) {
        clearTimeout(noteTimer);
        noteTimer = null;
      }
      const nextNote = noteInput.value;
      try {
        await updateBookmarkNote(state.db, b.place_key, nextNote);
        const target = state.bookmarks.find((item) => item.place_key === b.place_key);
        if (target) target.note = nextNote;
        b.note = nextNote;
        if (notify) showToast("已儲存筆記");
      } catch (err) {
        showToast(err instanceof Error ? err.message : "儲存筆記失敗");
      }
    };
    noteInput.addEventListener("input", () => {
      if (noteTimer) clearTimeout(noteTimer);
      noteTimer = setTimeout(() => {
        persistNote(false);
      }, 400);
    });
    noteInput.addEventListener("change", () => {
      persistNote(true);
    });

    const actions = document.createElement("div");
    actions.className = "place-actions";

    const mapBtn = document.createElement("button");
    mapBtn.type = "button";
    mapBtn.className = "mini-btn";
    const mapLbl = document.createElement("span");
    mapLbl.textContent = "導航";
    mapBtn.append(createIcon("nav", 13), mapLbl);
    mapBtn.addEventListener("click", () =>
      openExternalMap({ lat: b.lat, lng: b.lng, name: display.title })
    );

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "mini-btn";
    const delLbl = document.createElement("span");
    delLbl.textContent = "移除";
    delBtn.append(createIcon("close", 13), delLbl);
    delBtn.addEventListener("click", async () => {
      const snapshot: BookmarkRecord = { ...b, note: noteInput.value };
      try {
        await toggleBookmark(state.db, {
          place_key: b.place_key,
          name: b.place_name,
          branch: b.branch ?? "",
          category: b.category,
          city: b.city,
          district: b.district,
          address: b.address ?? "",
          summary: "",
          lat: b.lat,
          lng: b.lng,
          source: "bookmark",
          updated_at: b.created_at,
        });
        await renderSavedView(state, onBookmarkChanged);
        onBookmarkChanged();
        showSnackbar(
          `已移除「${display.title}」`,
          {
            label: "復原",
            onClick: () => {
              restoreBookmark(state.db, snapshot)
                .then(async () => {
                  await renderSavedView(state, onBookmarkChanged);
                  onBookmarkChanged();
                  showToast("已復原收藏");
                })
                .catch((err) => {
                  showToast(err instanceof Error ? err.message : "復原失敗");
                });
            },
          },
          5000
        );
      } catch (err) {
        showToast(err instanceof Error ? err.message : "移除收藏失敗");
      }
    });

    actions.append(mapBtn, delBtn);
    card.append(top, meta, noteInput, actions);
    frag.appendChild(card);
  }
  listEl.replaceChildren(frag);
}

export async function renderSavedView(
  state: AppRuntimeState,
  onBookmarkChanged: () => void
): Promise<void> {
  const bookmarks = await refreshBookmarksInState(state);
  renderBookmarkCards(bookmarks, state, onBookmarkChanged);
}

export function initSavedView(
  onExportBookmarks: () => Promise<void>,
  onImportFile: (file: File) => Promise<void>,
  onOpenPasteDialog: () => void
): void {
  const menuBtn = byId<HTMLButtonElement>("btn-saved-menu");
  menuBtn.replaceChildren(createIcon("more-vert", 20));
  const menuSheet = byId<HTMLDialogElement>("saved-menu-sheet");

  const setItem = (id: string, icon: Parameters<typeof createIcon>[0], text: string) => {
    const el = byId<HTMLElement>(id);
    const lbl = document.createElement("span");
    lbl.textContent = text;
    el.replaceChildren(createIcon(icon, 18), lbl);
  };
  setItem("sheet-saved-export", "download", "匯出 JSON 備份");
  setItem("sheet-saved-paste", "paste", "貼上 JSON 匯入");

  const fileLabel = document.querySelector<HTMLElement>(".file-sheet-item");
  const fileInput = byId<HTMLInputElement>("input-import-bookmarks-saved");
  if (fileLabel) {
    const lbl = document.createElement("span");
    lbl.textContent = "選取 JSON 檔案匯入";
    fileLabel.replaceChildren(createIcon("upload", 18), lbl, fileInput);
  }

  menuBtn.addEventListener("click", () => {
    menuSheet.showModal();
  });

  byId<HTMLButtonElement>("sheet-saved-export").addEventListener("click", () => {
    menuSheet.close();
    onExportBookmarks().catch((err) => {
      showToast(err instanceof Error ? err.message : "匯出備份失敗");
    });
  });

  fileInput.addEventListener("change", async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    menuSheet.close();
    try {
      await onImportFile(file);
    } finally {
      fileInput.value = "";
    }
  });

  byId<HTMLButtonElement>("sheet-saved-paste").addEventListener("click", () => {
    menuSheet.close();
    onOpenPasteDialog();
  });
}
