import { searchPlacesOffline } from "../native/db.js";
import { getCurrentGpsPosition } from "../native/location.js";
import type { AppRuntimeState } from "../state.js";
import type { PlaceCategory } from "../types.js";
import { byId, showToast } from "./dom.js";
import { createPlaceCardElement } from "./place_card.js";

export async function renderSearchView(
  state: AppRuntimeState,
  onBookmarkChanged?: () => void
): Promise<void> {
  const input = byId<HTMLInputElement>("search-input");
  const keyword = input.value;
  byId<HTMLButtonElement>("btn-search-clear").classList.toggle("hidden", !keyword.trim());

  const results = await searchPlacesOffline(state.db, {
    keyword,
    category: state.searchCategory,
    lat: state.currentLat,
    lng: state.currentLng,
    limit: 60,
  });

  const meta = byId<HTMLElement>("search-meta");
  meta.textContent =
    state.currentLat !== null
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
    listWrap.appendChild(createPlaceCardElement(r, state, onBookmarkChanged));
  }
}

export function initSearchView(
  state: AppRuntimeState,
  onBookmarkChanged: () => void
): void {
  let searchTimer: ReturnType<typeof setTimeout> | null = null;
  const input = byId<HTMLInputElement>("search-input");

  input.addEventListener("input", () => {
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      renderSearchView(state, onBookmarkChanged);
    }, 180);
  });

  byId<HTMLButtonElement>("btn-search-clear").addEventListener("click", () => {
    input.value = "";
    renderSearchView(state, onBookmarkChanged);
    input.focus();
  });

  document.querySelectorAll<HTMLButtonElement>("#search-cat-pills .pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      document
        .querySelectorAll("#search-cat-pills .pill")
        .forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.searchCategory = (btn.dataset.cat as PlaceCategory | "all") || "all";
      renderSearchView(state, onBookmarkChanged);
    });
  });

  byId<HTMLButtonElement>("btn-search-gps").addEventListener("click", async () => {
    const pos = await getCurrentGpsPosition(state.db);
    state.currentLat = pos.lat;
    state.currentLng = pos.lng;
    await renderSearchView(state, onBookmarkChanged);
    showToast("已依目前 GPS 座標排序");
  });
}
