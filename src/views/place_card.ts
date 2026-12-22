import { categoryLabel } from "../geo.js";
import { openExternalMap } from "../native/backup.js";
import { toggleBookmark } from "../native/db.js";
import {
  buildPlaceDisplayText,
  formatDistanceWithBearing,
  type LandmarkHint,
} from "../place_display.js";
import { refreshBookmarksInState, type AppRuntimeState } from "../state.js";
import type { PlaceRecord } from "../types.js";
import { showToast } from "./dom.js";

export interface PlaceCardDisplayOptions {
  refLat?: number | null;
  refLng?: number | null;
  isDuplicate?: boolean;
  landmark?: LandmarkHint | null;
}

export function createPlaceCardElement(
  place: PlaceRecord,
  state: AppRuntimeState,
  onBookmarkChanged?: () => void,
  displayOpts?: PlaceCardDisplayOptions
): HTMLElement {
  const item = document.createElement("div");
  item.className = "place-item";

  const display = buildPlaceDisplayText(place, {
    isDuplicate: displayOpts?.isDuplicate,
    landmark: displayOpts?.landmark,
  });

  const top = document.createElement("div");
  top.className = "place-top";

  const nameEl = document.createElement("span");
  nameEl.className = "place-name";
  nameEl.textContent = display.title;

  const distEl = document.createElement("span");
  distEl.className = "place-dist";
  distEl.textContent = formatDistanceWithBearing(
    place,
    displayOpts?.refLat ?? null,
    displayOpts?.refLng ?? null
  );

  top.append(nameEl, distEl);

  const meta = document.createElement("div");
  meta.className = "place-meta";
  const catBadge = document.createElement("span");
  catBadge.className = "cat-badge";
  catBadge.dataset.cat = place.category;
  catBadge.textContent = categoryLabel(place.category);
  meta.appendChild(catBadge);

  if (display.locationText) {
    const locSpan = document.createElement("span");
    locSpan.textContent = display.locationText;
    meta.appendChild(locSpan);
  }

  const actions = document.createElement("div");
  actions.className = "place-actions";

  const isSaved = state.savedKeySet.has(place.place_key);
  const saveBtn = document.createElement("button");
  saveBtn.type = "button";
  saveBtn.className = isSaved ? "mini-btn saved" : "mini-btn";
  saveBtn.textContent = isSaved ? "已收藏" : "收藏";
  saveBtn.addEventListener("click", async () => {
    const nowSaved = await toggleBookmark(state.db, place);
    await refreshBookmarksInState(state);
    saveBtn.className = nowSaved ? "mini-btn saved" : "mini-btn";
    saveBtn.textContent = nowSaved ? "已收藏" : "收藏";
    showToast(nowSaved ? `已收藏 ${display.title}` : `已取消收藏 ${display.title}`);
    onBookmarkChanged?.();
  });

  const mapBtn = document.createElement("button");
  mapBtn.type = "button";
  mapBtn.className = "mini-btn";
  mapBtn.textContent = "地圖導航";
  mapBtn.addEventListener("click", () =>
    openExternalMap({ lat: place.lat, lng: place.lng, name: display.title })
  );

  actions.append(saveBtn, mapBtn);
  item.append(top, meta, actions);
  return item;
}
