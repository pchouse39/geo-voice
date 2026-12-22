import { categoryLabel, isValidCoord } from "../geo.js";
import { openExternalMap } from "../native/backup.js";
import { toggleBookmark } from "../native/db.js";
import {
  buildPlaceDisplayText,
  computeBearingDeg,
  formatDistanceWithBearing,
  type LandmarkHint,
} from "../place_display.js";
import { refreshBookmarksInState, type AppRuntimeState } from "../state.js";
import type { PlaceRecord } from "../types.js";
import { showToast } from "./dom.js";
import { createIcon } from "./icons.js";

export interface PlaceCardDisplayOptions {
  refLat?: number | null;
  refLng?: number | null;
  isDuplicate?: boolean;
  landmark?: LandmarkHint | null;
}

function setSaveButtonVisual(btn: HTMLButtonElement, saved: boolean): void {
  btn.className = saved ? "mini-btn saved" : "mini-btn";
  const label = document.createElement("span");
  label.textContent = saved ? "已收藏" : "收藏";
  btn.replaceChildren(createIcon(saved ? "star-filled" : "star", 13), label);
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
  const refLat = displayOpts?.refLat ?? null;
  const refLng = displayOpts?.refLng ?? null;
  const canShowArrow =
    typeof place.distanceM === "number" &&
    place.distanceM >= 10 &&
    refLat !== null &&
    refLng !== null &&
    isValidCoord(refLat, refLng) &&
    isValidCoord(place.lat, place.lng);
  if (canShowArrow) {
    const bearing = computeBearingDeg(refLat!, refLng!, place.lat, place.lng);
    distEl.appendChild(createIcon("arrow", 12, bearing));
  }
  const distSpan = document.createElement("span");
  distSpan.textContent = formatDistanceWithBearing(place, refLat, refLng);
  distEl.appendChild(distSpan);

  top.append(nameEl, distEl);

  const meta = document.createElement("div");
  meta.className = "place-meta";
  const catBadge = document.createElement("span");
  catBadge.className = "cat-badge";
  catBadge.dataset.cat = place.category;
  const catLabel = document.createElement("span");
  catLabel.textContent = categoryLabel(place.category);
  catBadge.append(createIcon(place.category, 13), catLabel);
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
  setSaveButtonVisual(saveBtn, isSaved);
  saveBtn.addEventListener("click", async () => {
    const nowSaved = await toggleBookmark(state.db, place);
    await refreshBookmarksInState(state);
    setSaveButtonVisual(saveBtn, nowSaved);
    showToast(nowSaved ? `已收藏 ${display.title}` : `已取消收藏 ${display.title}`);
    onBookmarkChanged?.();
  });

  const mapBtn = document.createElement("button");
  mapBtn.type = "button";
  mapBtn.className = "mini-btn";
  const mapLabel = document.createElement("span");
  mapLabel.textContent = "地圖導航";
  mapBtn.append(createIcon("nav", 13), mapLabel);
  mapBtn.addEventListener("click", () =>
    openExternalMap({ lat: place.lat, lng: place.lng, name: display.title })
  );

  actions.append(saveBtn, mapBtn);
  item.append(top, meta, actions);
  return item;
}
