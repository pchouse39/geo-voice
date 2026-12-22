import { findNearbyPlaces, searchPlacesOffline, setSetting } from "../native/db.js";
import { getCurrentGpsPosition } from "../native/location.js";
import {
  countPlaceNames,
  deduplicatePlaces,
  isDuplicateInList,
  isGenericPlaceName,
  resolveReferenceLandmark,
  type LandmarkHint,
} from "../place_display.js";
import type { AppRuntimeState } from "../state.js";
import type { PlaceCategory } from "../types.js";
import { byId, showToast } from "./dom.js";
import { createPlaceCardElement } from "./place_card.js";

let searchRenderSeq = 0;

export async function renderSearchView(
  state: AppRuntimeState,
  onBookmarkChanged?: () => void
): Promise<void> {
  const reqSeq = ++searchRenderSeq;
  const input = byId<HTMLInputElement>("search-input");
  const keyword = input.value;
  byId<HTMLButtonElement>("btn-search-clear").classList.toggle("hidden", !keyword.trim());

  const rawResults = await searchPlacesOffline(state.db, {
    keyword,
    category: state.searchCategory,
    lat: state.currentLat,
    lng: state.currentLng,
    limit: 80,
  });
  if (reqSeq !== searchRenderSeq) return;
  const results = deduplicatePlaces(rawResults).slice(0, 60);

  const meta = byId<HTMLElement>("search-meta");
  meta.textContent =
    state.currentLat !== null
      ? `離線找到 ${results.length} 筆（依目前 GPS 距離排序）`
      : `離線找到 ${results.length} 筆（可點擊「GPS 排序」計算距離）`;

  const listWrap = byId<HTMLElement>("search-list");
  if (!results.length) {
    const empty = document.createElement("p");
    empty.className = "muted-text";
    empty.textContent = "查無符合之離線資料。";
    listWrap.replaceChildren(empty);
    return;
  }

  const nameCounts = countPlaceNames(results);
  const landmarkMap = new Map<string, LandmarkHint | null>();
  const needingTargets = results
    .filter((p) => (isDuplicateInList(p, nameCounts) || isGenericPlaceName(p.name)) && !p.branch && !p.address)
    .slice(0, 20);

  if (needingTargets.length > 0) {
    await Promise.all(
      needingTargets.map(async (target) => {
        const pool = await findNearbyPlaces(state.db, target.lat, target.lng, 600, "all", 12).catch(
          () => []
        );
        landmarkMap.set(target.place_key, resolveReferenceLandmark(target, pool, 600));
      })
    );
    if (reqSeq !== searchRenderSeq) return;
  }

  const frag = document.createDocumentFragment();
  for (const r of results) {
    const isDup = isDuplicateInList(r, nameCounts);
    const landmark = landmarkMap.get(r.place_key) ?? null;
    frag.appendChild(
      createPlaceCardElement(r, state, onBookmarkChanged, {
        refLat: state.currentLat,
        refLng: state.currentLng,
        isDuplicate: isDup,
        landmark,
      })
    );
  }
  listWrap.replaceChildren(frag);
}

export function initSearchView(
  state: AppRuntimeState,
  onBookmarkChanged: () => void
): void {
  let searchTimer: ReturnType<typeof setTimeout> | null = null;
  let gpsSorting = false;
  const input = byId<HTMLInputElement>("search-input");
  const gpsBtn = byId<HTMLButtonElement>("btn-search-gps");

  const clearPendingSearch = () => {
    if (searchTimer) {
      clearTimeout(searchTimer);
      searchTimer = null;
    }
  };

  input.addEventListener("input", () => {
    clearPendingSearch();
    searchTimer = setTimeout(() => {
      searchTimer = null;
      renderSearchView(state, onBookmarkChanged).catch((err) => {
        showToast(err instanceof Error ? err.message : "搜尋失敗");
      });
    }, 180);
  });

  byId<HTMLButtonElement>("btn-search-clear").addEventListener("click", () => {
    clearPendingSearch();
    input.value = "";
    renderSearchView(state, onBookmarkChanged).catch((err) => {
      showToast(err instanceof Error ? err.message : "搜尋失敗");
    });
    input.focus();
  });

  document.querySelectorAll<HTMLButtonElement>("#search-cat-pills .pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      clearPendingSearch();
      document
        .querySelectorAll("#search-cat-pills .pill")
        .forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.searchCategory = (btn.dataset.cat as PlaceCategory | "all") || "all";
      renderSearchView(state, onBookmarkChanged).catch((err) => {
        showToast(err instanceof Error ? err.message : "搜尋失敗");
      });
    });
  });

  gpsBtn.addEventListener("click", async () => {
    if (gpsSorting) return;
    gpsSorting = true;
    gpsBtn.disabled = true;
    try {
      const pos = await getCurrentGpsPosition(state.db);
      state.currentLat = pos.lat;
      state.currentLng = pos.lng;
      await Promise.all([
        setSetting(state.db, "last_lat", String(pos.lat)),
        setSetting(state.db, "last_lng", String(pos.lng)),
      ]);
      await renderSearchView(state, onBookmarkChanged);
      showToast("已依目前 GPS 座標排序");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "GPS 排序失敗");
    } finally {
      gpsBtn.disabled = false;
      gpsSorting = false;
    }
  });
}
