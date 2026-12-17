import { Capacitor } from "@capacitor/core";
import { Directory, Encoding, Filesystem } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import type { BookmarkRecord, DbDatabase, PlaceRecord } from "../types.js";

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
  const res = await db.query(
    `SELECT place_key, place_name, category, city, district, lat, lng, note, visited_at, created_at
     FROM user_bookmarks ORDER BY created_at DESC`
  );
  const bookmarks = (res.values ?? []) as unknown as BookmarkRecord[];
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
      directory: Directory.Documents,
      encoding: Encoding.UTF8,
    });
    await Share.share({
      title: "GeoVoice 本機收藏備份",
      text: `已匯出 ${bookmarks.length} 筆收藏與筆記`,
      url: writeRes.uri,
      dialogTitle: "匯出收藏備份檔",
    }).catch(() => undefined);
    return { filename, count: bookmarks.length, fileUri: writeRes.uri };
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

  let imported = 0;
  await db.execute("BEGIN TRANSACTION");
  try {
    for (const b of list) {
      if (!b?.place_key || !b?.place_name) continue;
      await db.run(
        `INSERT OR REPLACE INTO user_bookmarks
         (place_key, place_name, category, city, district, lat, lng, note, visited_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          String(b.place_key),
          String(b.place_name),
          String(b.category || "culture"),
          String(b.city || ""),
          String(b.district || ""),
          Number(b.lat || 0),
          Number(b.lng || 0),
          String(b.note || ""),
          String(b.visited_at || ""),
          String(b.created_at || new Date().toISOString()),
        ]
      );
      imported += 1;
    }
    await db.execute("COMMIT");
  } catch (err) {
    await db.execute("ROLLBACK").catch(() => undefined);
    throw err;
  }
  return imported;
}

export function openExternalMap(place: Pick<PlaceRecord, "lat" | "lng" | "name">): void {
  if (typeof window === "undefined") return;
  const q = encodeURIComponent(place.name);
  const geoUri = `geo:${place.lat},${place.lng}?q=${place.lat},${place.lng}(${q})`;
  if (Capacitor.isNativePlatform()) {
    window.location.href = geoUri;
    return;
  }
  window.open(geoUri, "_blank", "noopener");
}
