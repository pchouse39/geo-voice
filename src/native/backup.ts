import { Capacitor } from "@capacitor/core";
import { Directory, Encoding, Filesystem } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import { isValidCoord, normalizeCategory, sanitizeText } from "../geo.js";
import type { BookmarkRecord, DbDatabase, PlaceRecord } from "../types.js";
import { listBookmarks, runInDbTransaction } from "./db.js";

const MAX_IMPORT_BOOKMARKS = 5000;

export interface UserBackupPayload {
  app: "GeoVoice";
  exportedAt: string;
  bookmarks: BookmarkRecord[];
}

export async function exportBookmarksJson(db: DbDatabase): Promise<{
  filename: string;
  count: number;
  fileUri: string | null;
}> {
  const bookmarks = await listBookmarks(db);
  const payload: UserBackupPayload = {
    app: "GeoVoice",
    exportedAt: new Date().toISOString(),
    bookmarks,
  };
  const jsonText = JSON.stringify(payload, null, 2);
  const stamp = new Date().toISOString().slice(0, 10);
  const filename = `geovoice-bookmarks-${stamp}.json`;

  if (Capacitor.isNativePlatform()) {
    const writeRes = await Filesystem.writeFile({
      path: filename,
      data: jsonText,
      directory: Directory.Cache,
      encoding: Encoding.UTF8,
    });
    await Share.share({
      title: "GeoVoice 本機收藏備份",
      text: `已匯出 ${bookmarks.length} 筆收藏與筆記`,
      url: writeRes.uri,
      dialogTitle: "匯出收藏備份檔",
    });
    return { filename, count: bookmarks.length, fileUri: writeRes.uri };
  }

  if (typeof document !== "undefined" && typeof Blob !== "undefined" && typeof URL !== "undefined") {
    const blob = new Blob([jsonText], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  return { filename, count: bookmarks.length, fileUri: null };
}

export async function importBookmarksJson(
  db: DbDatabase,
  rawJson: string
): Promise<number> {
  let parsed: Partial<UserBackupPayload>;
  try {
    parsed = JSON.parse(rawJson) as Partial<UserBackupPayload>;
  } catch {
    throw new Error("備份檔 JSON 格式無效");
  }
  const list = Array.isArray(parsed?.bookmarks) ? parsed.bookmarks : [];
  if (!list.length) {
    throw new Error("備份檔中找不到有效的收藏資料");
  }
  if (list.length > MAX_IMPORT_BOOKMARKS) {
    throw new Error(`單次最多匯入 ${MAX_IMPORT_BOOKMARKS} 筆收藏`);
  }

  const imported = await runInDbTransaction(db, async () => {
    let count = 0;
    for (const b of list) {
      const placeKey = sanitizeText(b?.place_key, 200);
      const placeName = sanitizeText(b?.place_name, 200);
      if (!placeKey || !placeName) continue;

      const lat = Number(b.lat);
      const lng = Number(b.lng);
      if (!isValidCoord(lat, lng)) continue;

      const category = normalizeCategory(b.category, "culture");
      await db.run(
        `INSERT OR REPLACE INTO user_bookmarks
         (place_key, place_name, branch, category, city, district, address, lat, lng, note, visited_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          placeKey,
          placeName,
          sanitizeText(b.branch, 64),
          category,
          sanitizeText(b.city, 64),
          sanitizeText(b.district, 64),
          sanitizeText(b.address, 120),
          lat,
          lng,
          sanitizeText(b.note, 2000),
          sanitizeText(b.visited_at, 32),
          sanitizeText(b.created_at, 64) || new Date().toISOString(),
        ]
      );
      count += 1;
    }
    return count;
  });

  if (imported === 0) {
    throw new Error("備份檔中無任何通過格式驗證的收藏紀錄");
  }
  return imported;
}

export function openExternalMap(place: Pick<PlaceRecord, "lat" | "lng" | "name">): void {
  if (typeof window === "undefined") return;
  if (!isValidCoord(place.lat, place.lng)) return;
  const q = encodeURIComponent(sanitizeText(place.name, 120));
  const geoUri = `geo:${place.lat},${place.lng}?q=${place.lat},${place.lng}(${q})`;
  if (Capacitor.isNativePlatform()) {
    window.location.href = geoUri;
    return;
  }
  window.open(geoUri, "_blank", "noopener,noreferrer");
}
