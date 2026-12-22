import { categoryLabel, isValidCoord } from "../geo.js";
import { openExternalMap } from "../native/backup.js";
import { toggleBookmark } from "../native/db.js";
import { speakOfflineText } from "../native/tts.js";
import {
  buildPlaceDisplayText,
  computeBearingDeg,
  formatDistanceWithBearing,
  type LandmarkHint,
} from "../place_display.js";
import { refreshBookmarksInState, type AppRuntimeState } from "../state.js";
import type { PlaceRecord } from "../types.js";
import { byId, showToast } from "./dom.js";
import { createIcon } from "./icons.js";

export interface PlaceCardDisplayOptions {
  refLat?: number | null;
  refLng?: number | null;
  isDuplicate?: boolean;
  landmark?: LandmarkHint | null;
}

interface ActivePlaceSheetCtx {
  place: PlaceRecord;
  title: string;
  locationText: string;
  state: AppRuntimeState;
  onSyncSaveVisual?: (saved: boolean) => void;
  onBookmarkChanged?: () => void;
}

let activeSheetCtx: ActivePlaceSheetCtx | null = null;
let sheetInitialized = false;

function setSaveButtonVisual(btn: HTMLButtonElement, saved: boolean): void {
  btn.className = saved ? "mini-btn saved" : "mini-btn";
  const label = document.createElement("span");
  label.textContent = saved ? "已收藏" : "收藏";
  btn.replaceChildren(createIcon(saved ? "star-filled" : "star", 14), label);
}

function setSheetItemVisual(btn: HTMLButtonElement, icon: Parameters<typeof createIcon>[0], text: string): void {
  const lbl = document.createElement("span");
  lbl.textContent = text;
  btn.replaceChildren(createIcon(icon, 18), lbl);
}

export function initPlaceActionSheet(): void {
  if (sheetInitialized) return;
  sheetInitialized = true;

  const dialog = byId<HTMLDialogElement>("place-action-sheet");
  const saveBtn = byId<HTMLButtonElement>("place-sheet-save");
  const copyBtn = byId<HTMLButtonElement>("place-sheet-copy");
  const mapBtn = byId<HTMLButtonElement>("place-sheet-map");
  const speakBtn = byId<HTMLButtonElement>("place-sheet-speak");

  setSheetItemVisual(copyBtn, "copy", "複製位置資訊");
  setSheetItemVisual(mapBtn, "nav", "開啟外部地圖導航");
  setSheetItemVisual(speakBtn, "speaker", "語音朗讀此地點");

  saveBtn.addEventListener("click", async () => {
    const ctx = activeSheetCtx;
    if (!ctx) return;
    dialog.close();
    const nowSaved = await toggleBookmark(ctx.state.db, ctx.place);
    await refreshBookmarksInState(ctx.state);
    ctx.onSyncSaveVisual?.(nowSaved);
    showToast(nowSaved ? `已收藏 ${ctx.title}` : `已取消收藏 ${ctx.title}`);
    ctx.onBookmarkChanged?.();
  });

  copyBtn.addEventListener("click", async () => {
    const ctx = activeSheetCtx;
    if (!ctx) return;
    dialog.close();
    const text = [ctx.title, ctx.locationText].filter(Boolean).join("，");
    try {
      await navigator.clipboard.writeText(text);
      showToast("已複製位置資訊");
    } catch {
      showToast("無法存取剪貼簿");
    }
  });

  mapBtn.addEventListener("click", () => {
    const ctx = activeSheetCtx;
    if (!ctx) return;
    dialog.close();
    openExternalMap({ lat: ctx.place.lat, lng: ctx.place.lng, name: ctx.title });
  });

  speakBtn.addEventListener("click", async () => {
    const ctx = activeSheetCtx;
    if (!ctx) return;
    dialog.close();
    const script = [
      ctx.title,
      ctx.locationText ? `位於${ctx.locationText}` : "",
      ctx.place.summary || "",
    ]
      .filter(Boolean)
      .join("，");
    try {
      await speakOfflineText(script);
    } catch {
      showToast("語音播報失敗，請確認裝置已安裝中文語音包");
    }
  });
}

function openPlaceActionSheet(ctx: ActivePlaceSheetCtx): void {
  initPlaceActionSheet();
  activeSheetCtx = ctx;
  const dialog = byId<HTMLDialogElement>("place-action-sheet");
  byId<HTMLElement>("place-sheet-title").textContent = ctx.title;
  byId<HTMLElement>("place-sheet-sub").textContent =
    ctx.locationText || categoryLabel(ctx.place.category);
  const isSaved = ctx.state.savedKeySet.has(ctx.place.place_key);
  setSheetItemVisual(
    byId<HTMLButtonElement>("place-sheet-save"),
    isSaved ? "star-filled" : "star",
    isSaved ? "取消收藏" : "加入收藏"
  );
  dialog.showModal();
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
  mapLabel.textContent = "導航";
  mapBtn.append(createIcon("nav", 13), mapLabel);
  mapBtn.addEventListener("click", () =>
    openExternalMap({ lat: place.lat, lng: place.lng, name: display.title })
  );

  const moreBtn = document.createElement("button");
  moreBtn.type = "button";
  moreBtn.className = "icon-btn place-more-btn";
  moreBtn.setAttribute("aria-label", `${display.title} 更多操作`);
  moreBtn.appendChild(createIcon("more-vert", 18));
  moreBtn.addEventListener("click", () =>
    openPlaceActionSheet({
      place,
      title: display.title,
      locationText: display.locationText,
      state,
      onSyncSaveVisual: (saved) => setSaveButtonVisual(saveBtn, saved),
      onBookmarkChanged,
    })
  );

  actions.append(saveBtn, mapBtn, moreBtn);
  item.append(top, meta, actions);
  return item;
}
