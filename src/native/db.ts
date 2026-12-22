import { Capacitor } from "@capacitor/core";
import { CapacitorSQLite, SQLiteConnection, type SQLiteDBConnection } from "@capacitor-community/sqlite";
import bundledTownships from "../../assets/data/tw_townships.json";
import { bboxMarginDeg, haversineDistanceM, normalizeCategory } from "../geo.js";
import { normalizeThemeMode } from "../theme.js";
import type {
  AutoSyncMode,
  BookmarkRecord,
  DbDatabase,
  DbQueryResult,
  DbRunResult,
  PlaceCategory,
  PlaceRecord,
  ThemeMode,
  TownshipRecord,
} from "../types.js";
import { BUNDLED_DATA_VERSION } from "../version.js";
import { MemoryGeoDb } from "./memory_db.js";
import { DB_NAME, SCHEMA_STATEMENTS, UPSERT_BATCH_SIZE } from "./schema.js";

export { DB_NAME, MemoryGeoDb, SCHEMA_STATEMENTS };

class CapacitorDbAdapter implements DbDatabase {
  constructor(private readonly conn: SQLiteDBConnection) {}

  async execute(sql: string): Promise<void> {
    await this.conn.execute(sql);
  }

  async run(sql: string, values: unknown[] = []): Promise<DbRunResult> {
    const res = await this.conn.run(sql, values, false);
    return { changes: res.changes };
  }

  async query(sql: string, values: unknown[] = []): Promise<DbQueryResult> {
    const res = await this.conn.query(sql, values);
    return { values: res.values as Record<string, unknown>[] | undefined };
  }
}

const dbTxLocks = new WeakMap<DbDatabase, Promise<void>>();

/**
 * 依資料庫實例序列化交易，防止背景同步、區域補抓與備份匯入同時呼叫 BEGIN TRANSACTION。
 */
export async function runInDbTransaction<T>(
  db: DbDatabase,
  task: () => Promise<T>
): Promise<T> {
  const prev = dbTxLocks.get(db) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  dbTxLocks.set(db, prev.then(() => gate));

  await prev;
  await db.execute("BEGIN TRANSACTION");
  try {
    const result = await task();
    await db.execute("COMMIT");
    return result;
  } catch (err) {
    await db.execute("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    release();
  }
}

export function escapeLike(input: string): string {
  return input.replace(/[\\%_]/g, "\\$&");
}

function mapPlaceRow(row: Record<string, unknown>): PlaceRecord {
  return {
    id: row.id !== undefined ? Number(row.id) : undefined,
    place_key: String(row.place_key ?? ""),
    name: String(row.name ?? ""),
    branch: String(row.branch ?? ""),
    category: normalizeCategory(row.category, "culture"),
    city: String(row.city ?? ""),
    district: String(row.district ?? ""),
    address: String(row.address ?? ""),
    summary: String(row.summary ?? ""),
    lat: Number(row.lat ?? 0),
    lng: Number(row.lng ?? 0),
    source: String(row.source ?? ""),
    updated_at: String(row.updated_at ?? ""),
  };
}

function mapBookmarkRow(row: Record<string, unknown>): BookmarkRecord {
  return {
    id: row.id !== undefined ? Number(row.id) : undefined,
    place_key: String(row.place_key ?? ""),
    place_name: String(row.place_name ?? ""),
    branch: String(row.branch ?? ""),
    category: normalizeCategory(row.category, "culture"),
    city: String(row.city ?? ""),
    district: String(row.district ?? ""),
    address: String(row.address ?? ""),
    lat: Number(row.lat ?? 0),
    lng: Number(row.lng ?? 0),
    note: String(row.note ?? ""),
    visited_at: String(row.visited_at ?? ""),
    created_at: String(row.created_at ?? ""),
  };
}

function mapTownshipRow(row: Record<string, unknown>): TownshipRecord {
  return {
    city: String(row.city ?? ""),
    district: String(row.district ?? ""),
    lat: Number(row.lat ?? 0),
    lng: Number(row.lng ?? 0),
  };
}

let cachedDb: DbDatabase | null = null;
let initDbPromise: Promise<DbDatabase> | null = null;

async function ensureSchemaAndDefaults(adapter: DbDatabase): Promise<void> {
  // 確保舊版手機資料庫先補上 places.branch 與 user_bookmarks.branch/address 欄位
  const preInfo = await adapter.query(`PRAGMA table_info(places)`).catch(() => ({ values: [] }));
  const cols = preInfo.values ?? [];
  if (cols.length > 0 && !cols.some((c) => String(c.name) === "branch")) {
    await adapter.execute(`ALTER TABLE places ADD COLUMN branch TEXT NOT NULL DEFAULT ''`);
  }
  const bmInfo = await adapter
    .query(`PRAGMA table_info(user_bookmarks)`)
    .catch(() => ({ values: [] }));
  const bmCols = bmInfo.values ?? [];
  if (bmCols.length > 0) {
    if (!bmCols.some((c) => String(c.name) === "branch")) {
      await adapter.execute(`ALTER TABLE user_bookmarks ADD COLUMN branch TEXT NOT NULL DEFAULT ''`);
    }
    if (!bmCols.some((c) => String(c.name) === "address")) {
      await adapter.execute(`ALTER TABLE user_bookmarks ADD COLUMN address TEXT NOT NULL DEFAULT ''`);
    }
  }
  for (const stmt of SCHEMA_STATEMENTS) {
    await adapter.execute(stmt);
  }
  if (!(await getSetting(adapter, "data_version"))) {
    await setSetting(adapter, "data_version", BUNDLED_DATA_VERSION);
  }
  if (!(await getSetting(adapter, "auto_sync_mode"))) {
    await setSetting(adapter, "auto_sync_mode", "wifi");
  }
  if (!(await getSetting(adapter, "theme_mode"))) {
    await setSetting(adapter, "theme_mode", "auto");
  }
}

/**
 * 開啟手機端預載 SQLite 資料庫（併發安全，若 places 意外空白且無收藏紀錄時自動補複製）。
 */
export async function openOfflineDatabase(): Promise<DbDatabase> {
  if (cachedDb) return cachedDb;
  if (initDbPromise) return initDbPromise;

  initDbPromise = (async () => {
    if (!Capacitor.isNativePlatform()) {
      const mem = new MemoryGeoDb();
      mem.townships = (bundledTownships as TownshipRecord[]).map((t) => ({ ...t }));
      await ensureSchemaAndDefaults(mem);
      cachedDb = mem;
      return mem;
    }

    const sqlite = new SQLiteConnection(CapacitorSQLite);
    const existsRes = await sqlite.isDatabase(DB_NAME);
    if (!existsRes.result) {
      await sqlite.copyFromAssets(false).catch((err) => {
        console.warn("[db] copyFromAssets(false) failed:", err);
      });
    }

    const hasConn = await sqlite.isConnection(DB_NAME, false);
    let conn = hasConn.result
      ? await sqlite.retrieveConnection(DB_NAME, false)
      : await sqlite.createConnection(DB_NAME, false, "no-encryption", 1, false);

    await conn.open();
    let adapter = new CapacitorDbAdapter(conn);
    await ensureSchemaAndDefaults(adapter);

    const countRes = await adapter.query(`SELECT COUNT(*) AS cnt FROM places`);
    const placeCnt = Number(countRes.values?.[0]?.cnt ?? 0);
    if (placeCnt === 0) {
      const bmRes = await adapter.query(`SELECT COUNT(*) AS cnt FROM user_bookmarks`);
      const bmCnt = Number(bmRes.values?.[0]?.cnt ?? 0);
      if (bmCnt === 0) {
        await conn.close();
        await sqlite.closeConnection(DB_NAME, false).catch(() => undefined);
        await sqlite.copyFromAssets(true).catch((err) => {
          console.warn("[db] copyFromAssets(true) recovery failed:", err);
        });
        conn = await sqlite.createConnection(DB_NAME, false, "no-encryption", 1, false);
        await conn.open();
        adapter = new CapacitorDbAdapter(conn);
        await ensureSchemaAndDefaults(adapter);
      }
    }

    cachedDb = adapter;
    return adapter;
  })();

  try {
    return await initDbPromise;
  } catch (err) {
    initDbPromise = null;
    throw err;
  }
}

export async function getSetting(db: DbDatabase, key: string): Promise<string | null> {
  const res = await db.query(`SELECT setting_value FROM app_settings WHERE setting_key = ?`, [key]);
  const row = res.values?.[0];
  return row ? String(row.setting_value) : null;
}

export async function setSetting(db: DbDatabase, key: string, value: string): Promise<void> {
  await db.run(
    `INSERT OR REPLACE INTO app_settings (setting_key, setting_value, updated_at) VALUES (?, ?, ?)`,
    [key, value, new Date().toISOString()]
  );
}

export async function getAutoSyncMode(db: DbDatabase): Promise<AutoSyncMode> {
  const val = await getSetting(db, "auto_sync_mode");
  if (val === "always" || val === "off" || val === "wifi") return val;
  return "wifi";
}

export async function getThemeMode(db: DbDatabase): Promise<ThemeMode> {
  const val = await getSetting(db, "theme_mode");
  return normalizeThemeMode(val);
}

export async function loadAllTownships(db: DbDatabase): Promise<TownshipRecord[]> {
  const res = await db.query(`SELECT city, district, lat, lng FROM townships`);
  return (res.values ?? []).map(mapTownshipRow);
}

export async function findNearbyPlaces(
  db: DbDatabase,
  lat: number,
  lng: number,
  radiusM: number,
  categoryFilter: PlaceCategory | "all" = "all",
  limit = 60
): Promise<PlaceRecord[]> {
  const { latDeg, lngDeg } = bboxMarginDeg(radiusM, lat);
  const cosScale = Math.max(0.01, Math.cos((lat * Math.PI) / 180)) ** 2;
  const sqlLimit = Math.max(limit * 4, 200);
  const params: unknown[] = [lat - latDeg, lat + latDeg, lng - lngDeg, lng + lngDeg];
  let sql = `SELECT id, place_key, name, branch, category, city, district, address, summary, lat, lng, source, updated_at
             FROM places
             WHERE lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?`;
  if (categoryFilter !== "all") {
    sql += ` AND category = ?`;
    params.push(categoryFilter);
  }
  sql += ` ORDER BY ((lat - ?) * (lat - ?) + (lng - ?) * (lng - ?) * ?) ASC LIMIT ?`;
  params.push(lat, lat, lng, lng, cosScale, sqlLimit);

  const res = await db.query(sql, params);
  const rows = (res.values ?? []).map(mapPlaceRow);

  const matched: PlaceRecord[] = [];
  for (const r of rows) {
    const dist = Math.round(haversineDistanceM(lat, lng, r.lat, r.lng));
    if (dist <= radiusM) {
      matched.push({ ...r, distanceM: dist });
    }
  }

  matched.sort((a, b) => (a.distanceM ?? 0) - (b.distanceM ?? 0));
  return matched.slice(0, limit);
}

export async function searchPlacesOffline(
  db: DbDatabase,
  opts: {
    keyword?: string;
    category?: PlaceCategory | "all";
    city?: string;
    lat?: number | null;
    lng?: number | null;
    limit?: number;
  }
): Promise<PlaceRecord[]> {
  const keyword = (opts.keyword ?? "").trim();
  const category = opts.category ?? "all";
  const city = (opts.city ?? "").trim();
  const limit = opts.limit ?? 80;

  const clauses: string[] = ["1=1"];
  const params: unknown[] = [];

  if (keyword) {
    const likeVal = `%${escapeLike(keyword)}%`;
    clauses.push(
      `(name LIKE ? ESCAPE '\\' OR branch LIKE ? ESCAPE '\\' OR city LIKE ? ESCAPE '\\' OR district LIKE ? ESCAPE '\\' OR address LIKE ? ESCAPE '\\')`
    );
    params.push(likeVal, likeVal, likeVal, likeVal, likeVal);
  }
  if (category !== "all") {
    clauses.push(`category = ?`);
    params.push(category);
  }
  if (city) {
    clauses.push(`city = ?`);
    params.push(city);
  }

  const hasCoords =
    typeof opts.lat === "number" &&
    Number.isFinite(opts.lat) &&
    typeof opts.lng === "number" &&
    Number.isFinite(opts.lng);

  let sql = `SELECT id, place_key, name, branch, category, city, district, address, summary, lat, lng, source, updated_at
             FROM places
             WHERE ${clauses.join(" AND ")}`;

  const orderClauses: string[] = [];
  if (keyword) {
    orderClauses.push(`CASE WHEN name LIKE ? ESCAPE '\\' THEN 0 ELSE 1 END ASC`);
    params.push(`${escapeLike(keyword)}%`);
  }
  if (hasCoords) {
    const cosScale = Math.max(0.01, Math.cos((opts.lat! * Math.PI) / 180)) ** 2;
    orderClauses.push(`((lat - ?) * (lat - ?) + (lng - ?) * (lng - ?) * ?) ASC`);
    params.push(opts.lat, opts.lat, opts.lng, opts.lng, cosScale);
  }
  if (orderClauses.length > 0) {
    sql += ` ORDER BY ${orderClauses.join(", ")}`;
  }
  sql += ` LIMIT ?`;
  params.push(limit);

  const res = await db.query(sql, params);
  const rows = (res.values ?? []).map(mapPlaceRow);

  if (!hasCoords) {
    return rows;
  }

  const kwLower = keyword.toLowerCase();
  const withDist = rows.map((r) => ({
    ...r,
    distanceM: Math.round(haversineDistanceM(opts.lat!, opts.lng!, r.lat, r.lng)),
  }));
  withDist.sort((a, b) => {
    if (kwLower) {
      const pa = a.name.toLowerCase().startsWith(kwLower) ? 0 : 1;
      const pb = b.name.toLowerCase().startsWith(kwLower) ? 0 : 1;
      if (pa !== pb) return pa - pb;
    }
    return (a.distanceM ?? 0) - (b.distanceM ?? 0);
  });
  return withDist;
}

/**
 * 分批多列原子寫入圖資（採 ON CONFLICT DO UPDATE 保留非空 address / summary，並完整保留 user_bookmarks）。
 */
export async function upsertPlacesTransaction(
  db: DbDatabase,
  records: Omit<PlaceRecord, "id" | "distanceM">[],
  afterWrite?: () => Promise<void>
): Promise<number> {
  if (!records.length) {
    if (afterWrite) {
      await runInDbTransaction(db, afterWrite);
    }
    return 0;
  }

  return runInDbTransaction(db, async () => {
    let written = 0;
    for (let i = 0; i < records.length; i += UPSERT_BATCH_SIZE) {
      const chunk = records.slice(i, i + UPSERT_BATCH_SIZE);
      const placeholders = chunk.map(() => "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").join(", ");
      const values: unknown[] = [];
      for (const r of chunk) {
        values.push(
          r.place_key,
          r.name,
          r.branch ?? "",
          r.category,
          r.city,
          r.district,
          r.address,
          r.summary,
          r.lat,
          r.lng,
          r.source,
          r.updated_at
        );
      }
      await db.run(
        `INSERT INTO places
         (place_key, name, branch, category, city, district, address, summary, lat, lng, source, updated_at)
         VALUES ${placeholders}
         ON CONFLICT(place_key) DO UPDATE SET
           name = excluded.name,
           branch = CASE WHEN excluded.branch <> '' THEN excluded.branch ELSE places.branch END,
           category = excluded.category,
           city = CASE WHEN excluded.city <> '' THEN excluded.city ELSE places.city END,
           district = CASE WHEN excluded.district <> '' THEN excluded.district ELSE places.district END,
           address = CASE WHEN excluded.address <> '' THEN excluded.address ELSE places.address END,
           summary = CASE WHEN excluded.summary <> '' THEN excluded.summary ELSE places.summary END,
           lat = excluded.lat,
           lng = excluded.lng,
           source = excluded.source,
           updated_at = excluded.updated_at`,
        values
      );
      written += chunk.length;
    }
    if (afterWrite) {
      await afterWrite();
    }
    return written;
  });
}

export async function toggleBookmark(
  db: DbDatabase,
  place: PlaceRecord
): Promise<boolean> {
  const existing = await db.query(
    `SELECT 1 AS hit FROM user_bookmarks WHERE place_key = ? LIMIT 1`,
    [place.place_key]
  );
  if ((existing.values?.length ?? 0) > 0) {
    await db.run(`DELETE FROM user_bookmarks WHERE place_key = ?`, [place.place_key]);
    return false;
  }
  const now = new Date().toISOString();
  await db.run(
    `INSERT OR REPLACE INTO user_bookmarks
     (place_key, place_name, branch, category, city, district, address, lat, lng, note, visited_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      place.place_key,
      place.name,
      place.branch ?? "",
      place.category,
      place.city,
      place.district,
      place.address ?? "",
      place.lat,
      place.lng,
      "",
      now.slice(0, 10),
      now,
    ]
  );
  return true;
}

export async function restoreBookmark(
  db: DbDatabase,
  bookmark: BookmarkRecord
): Promise<void> {
  await db.run(
    `INSERT OR REPLACE INTO user_bookmarks
     (place_key, place_name, branch, category, city, district, address, lat, lng, note, visited_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      bookmark.place_key,
      bookmark.place_name,
      bookmark.branch ?? "",
      bookmark.category,
      bookmark.city,
      bookmark.district,
      bookmark.address ?? "",
      bookmark.lat,
      bookmark.lng,
      bookmark.note ?? "",
      bookmark.visited_at ?? "",
      bookmark.created_at || new Date().toISOString(),
    ]
  );
}

export async function updateBookmarkNote(
  db: DbDatabase,
  placeKey: string,
  note: string
): Promise<void> {
  await db.run(`UPDATE user_bookmarks SET note = ? WHERE place_key = ?`, [note, placeKey]);
}

export async function listBookmarks(db: DbDatabase): Promise<BookmarkRecord[]> {
  const res = await db.query(
    `SELECT id, place_key, place_name, branch, category, city, district, address, lat, lng, note, visited_at, created_at
     FROM user_bookmarks ORDER BY created_at DESC`
  );
  return (res.values ?? []).map(mapBookmarkRow);
}

export async function getDatabaseStats(db: DbDatabase): Promise<{
  totalPlaces: number;
  byCategory: Record<string, number>;
  bookmarkCount: number;
  dataVersion: string;
  autoSyncMode: AutoSyncMode;
  themeMode: ThemeMode;
  lastSyncAt: string | null;
}> {
  const [catRes, bmCountRes, ver, mode, theme, lastSync] = await Promise.all([
    db.query(`SELECT category, COUNT(*) AS total FROM places GROUP BY category`),
    db.query(`SELECT COUNT(*) AS cnt FROM user_bookmarks`),
    getSetting(db, "data_version"),
    getAutoSyncMode(db),
    getThemeMode(db),
    getSetting(db, "last_auto_sync_at"),
  ]);

  const byCategory: Record<string, number> = {};
  let totalPlaces = 0;
  for (const row of catRes.values ?? []) {
    const cat = String(row.category);
    const cnt = Number(row.total) || 0;
    byCategory[cat] = cnt;
    totalPlaces += cnt;
  }

  return {
    totalPlaces,
    byCategory,
    bookmarkCount: Number(bmCountRes.values?.[0]?.cnt ?? 0),
    dataVersion: ver || BUNDLED_DATA_VERSION,
    autoSyncMode: mode,
    themeMode: theme,
    lastSyncAt: lastSync,
  };
}
