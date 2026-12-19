import { categoryLabel, formatDistance } from "../geo.js";
import { openExternalMap } from "../native/backup.js";
import { toggleBookmark } from "../native/db.js";
import { refreshBookmarksInState, type AppRuntimeState } from "../state.js";
import type { PlaceRecord } from "../types.js";
import { showToast } from "./dom.js";

export function createPlaceCardElement(
  place: PlaceRecord,
  state: AppRuntimeState,
  onBookmarkChanged?: () => void
): HTMLElement {
  const item = document.createElement("div");
  item.className = "place-item";

  const top = document.createElement("div");
  top.className = "place-top";

  const nameEl = document.createElement("span");
  nameEl.className = "place-name";
  nameEl.textContent = place.name;

  const distEl = document.createElement("span");
  distEl.className = "place-dist";
  distEl.textContent =
    typeof place.distanceM === "number" ? formatDistance(place.distanceM) : place.city || "";

  top.append(nameEl, distEl);

  const meta = document.createElement("div");
  meta.className = "place-meta";
  const catBadge = document.createElement("span");
  catBadge.className = "cat-badge";
  catBadge.dataset.cat = place.category;
  catBadge.textContent = categoryLabel(place.category);
  meta.appendChild(catBadge);

  const locLabel = [place.city, place.district, place.address].filter(Boolean).join(" ");
  if (locLabel) {
    const locSpan = document.createElement("span");
    locSpan.textContent = locLabel;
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
    showToast(nowSaved ? `已收藏 ${place.name}` : `已取消收藏 ${place.name}`);
    onBookmarkChanged?.();
  });

  const mapBtn = document.createElement("button");
  mapBtn.type = "button";
  mapBtn.className = "mini-btn";
  mapBtn.textContent = "地圖導航";
  mapBtn.addEventListener("click", () => openExternalMap(place));

  actions.append(saveBtn, mapBtn);
  item.append(top, meta, actions);
  return item;
}
