import { Capacitor } from "@capacitor/core";
import { CapacitorSQLite, SQLiteConnection, type SQLiteDBConnection } from "@capacitor-community/sqlite";
import { bboxMarginDeg, haversineDistanceM } from "../geo.js";
import type {
  AutoSyncMode,
  BookmarkRecord,
  DbDatabase,
  DbQueryResult,
  DbRunResult,
  PlaceCategory,
  PlaceRecord,
  TownshipRecord,
} from "../types.js";
import { BUNDLED_DATA_VERSION } from "../version.js";

export const DB_NAME = "geovoice_offline";

export const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS places (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    place_key TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    city TEXT NOT NULL,
    district TEXT NOT NULL,
    address TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '',
    lat REAL NOT NULL,
    lng REAL NOT NULL,
    source TEXT NOT NULL DEFAULT 'bundled_osm',
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_places_lat_lng ON places(lat, lng)`,
  `CREATE INDEX IF NOT EXISTS idx_places_category ON places(category)`,
  `CREATE INDEX IF NOT EXISTS idx_places_name ON places(name)`,
  `CREATE INDEX IF NOT EXISTS idx_places_city_district ON places(city, district)`,
  `CREATE TABLE IF NOT EXISTS townships (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    city TEXT NOT NULL,
    district TEXT NOT NULL,
    lat REAL NOT NULL,
    lng REAL NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS user_bookmarks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    place_key TEXT NOT NULL UNIQUE,
    place_name TEXT NOT NULL,
    category TEXT NOT NULL,
    city TEXT NOT NULL,
    district TEXT NOT NULL,
    lat REAL NOT NULL,
    lng REAL NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    visited_at TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS app_settings (
    setting_key TEXT PRIMARY KEY,
    setting_value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
];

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

/**
 * 供瀏覽器預覽與 Vitest 單元測試使用之記憶體資料庫替身（模擬 SQLite 核心查詢語法）。
 */
export class MemoryGeoDb implements DbDatabase {
  public places: PlaceRecord[] = [];
  public townships: TownshipRecord[] = [];
  public bookmarks: BookmarkRecord[] = [];
  public settings = new Map<string, { value: string; updatedAt: string }>();
  private nextId = 1;

  async execute(_sql: string): Promise<void> {
    // No-op in memory mock
  }

  async run(sql: string, values: unknown[] = []): Promise<DbRunResult> {
    const upper = sql.trim().toUpperCase();
    if (upper.startsWith("INSERT OR REPLACE INTO PLACES") || upper.startsWith("INSERT INTO PLACES")) {
      const [
        place_key,
        name,
        category,
        city,
        district,
        address,
        summary,
        lat,
        lng,
        source,
        updated_at,
      ] = values as [string, string, PlaceCategory, string, string, string, string, number, number, string, string];
      const existingIdx = this.places.findIndex((p) => p.place_key === place_key);
      const rec: PlaceRecord = {
        id: existingIdx >= 0 ? this.places[existingIdx].id : this.nextId++,
        place_key,
        name,
        category,
        city,
        district,
        address,
        summary,
        lat: Number(lat),
        lng: Number(lng),
        source,
        updated_at,
      };
      if (existingIdx >= 0) this.places[existingIdx] = rec;
      else this.places.push(rec);
      return { changes: { changes: 1, lastId: rec.id } };
    }

    if (upper.startsWith("INSERT INTO TOWNSHIPS")) {
      const [city, district, lat, lng] = values as [string, string, number, number];
      this.townships.push({ city, district, lat: Number(lat), lng: Number(lng) });
      return { changes: { changes: 1 } };
    }

    if (upper.startsWith("INSERT OR REPLACE INTO USER_BOOKMARKS")) {
      const [place_key, place_name, category, city, district, lat, lng, note, visited_at, created_at] =
        values as [string, string, PlaceCategory, string, string, number, number, string, string, string];
      const existingIdx = this.bookmarks.findIndex((b) => b.place_key === place_key);
      const rec: BookmarkRecord = {
        id: existingIdx >= 0 ? this.bookmarks[existingIdx].id : this.nextId++,
        place_key,
        place_name,
        category,
        city,
        district,
        lat: Number(lat),
        lng: Number(lng),
        note,
        visited_at,
        created_at,
      };
      if (existingIdx >= 0) this.bookmarks[existingIdx] = rec;
      else this.bookmarks.push(rec);
      return { changes: { changes: 1, lastId: rec.id } };
    }

    if (upper.startsWith("DELETE FROM USER_BOOKMARKS WHERE PLACE_KEY")) {
      const key = String(values[0]);
      const before = this.bookmarks.length;
      this.bookmarks = this.bookmarks.filter((b) => b.place_key !== key);
      return { changes: { changes: before - this.bookmarks.length } };
    }

    if (upper.startsWith("UPDATE USER_BOOKMARKS SET NOTE")) {
      const [note, key] = values as [string, string];
      const target = this.bookmarks.find((b) => b.place_key === key);
      if (target) target.note = note;
      return { changes: { changes: target ? 1 : 0 } };
    }

    if (upper.startsWith("INSERT OR REPLACE INTO APP_SETTINGS")) {
      const [k, v, u] = values as [string, string, string];
      this.settings.set(k, { value: v, updatedAt: u });
      return { changes: { changes: 1 } };
    }

    return { changes: { changes: 0 } };
  }

  async query(sql: string, values: unknown[] = []): Promise<DbQueryResult> {
    const upper = sql.trim().toUpperCase();

    if (upper.includes("FROM TOWNSHIPS")) {
      return { values: this.townships.map((t) => ({ ...t })) };
    }

    if (upper.includes("FROM APP_SETTINGS")) {
      if (upper.includes("WHERE SETTING_KEY = ?")) {
        const item = this.settings.get(String(values[0]));
        return {
          values: item
            ? [{ setting_key: values[0], setting_value: item.value, updated_at: item.updatedAt }]
            : [],
        };
      }
      if (upper.includes("IN (")) {
        const keys = new Set(values.map(String));
        return {
          values: [...this.settings.entries()]
            .filter(([k]) => keys.has(k))
            .map(([k, v]) => ({ setting_key: k, setting_value: v.value, updated_at: v.updatedAt })),
        };
      }
      return {
        values: [...this.settings.entries()].map(([k, v]) => ({
          setting_key: k,
          setting_value: v.value,
          updated_at: v.updatedAt,
        })),
      };
    }

    if (upper.includes("FROM USER_BOOKMARKS")) {
      const sorted = [...this.bookmarks].sort((a, b) =>
        b.created_at.localeCompare(a.created_at)
      );
      return { values: sorted.map((b) => ({ ...b })) };
    }

    if (upper.includes("COUNT(*) AS TOTAL") && upper.includes("FROM PLACES")) {
      const counts = new Map<string, number>();
      for (const p of this.places) {
        counts.set(p.category, (counts.get(p.category) ?? 0) + 1);
      }
      return {
        values: [...counts.entries()].map(([category, total]) => ({ category, total })),
      };
    }

    if (upper.includes("FROM PLACES")) {
      let filtered = [...this.places];
      let argIdx = 0;

      if (upper.includes("LAT BETWEEN ? AND ? AND LNG BETWEEN ? AND ?")) {
        const minLat = Number(values[argIdx++]);
        const maxLat = Number(values[argIdx++]);
        const minLng = Number(values[argIdx++]);
        const maxLng = Number(values[argIdx++]);
        filtered = filtered.filter(
          (p) => p.lat >= minLat && p.lat <= maxLat && p.lng >= minLng && p.lng <= maxLng
        );
      }

      if (upper.includes("NAME LIKE ?")) {
        const pattern = String(values[argIdx]).replace(/%/g, "").toLowerCase();
        argIdx += 4;
        filtered = filtered.filter(
          (p) =>
            p.name.toLowerCase().includes(pattern) ||
            p.city.toLowerCase().includes(pattern) ||
            p.district.toLowerCase().includes(pattern) ||
            p.address.toLowerCase().includes(pattern)
        );
      }

      if (upper.includes("CATEGORY = ?")) {
        const cat = String(values[argIdx++]);
        filtered = filtered.filter((p) => p.category === cat);
      }

      if (upper.includes("CITY = ?")) {
        const city = String(values[argIdx++]);
        filtered = filtered.filter((p) => p.city === city);
      }

      if (upper.includes("ORDER BY ((LAT - ?)")) {
        const refLat = Number(values[argIdx++]);
        argIdx++;
        const refLng = Number(values[argIdx++]);
        argIdx++;
        filtered.sort((a, b) => {
          const da = (a.lat - refLat) ** 2 + (a.lng - refLng) ** 2;
          const db = (b.lat - refLat) ** 2 + (b.lng - refLng) ** 2;
          return da - db;
        });
      }

      const limitMatch = /LIMIT\s+\?/i.exec(sql);
      if (limitMatch) {
        const lim = Number(values[argIdx] ?? 100);
        filtered = filtered.slice(0, lim);
      }

      return { values: filtered.map((p) => ({ ...p })) };
    }

    return { values: [] };
  }
}

let cachedDb: DbDatabase | null = null;

/**
 * 開啟手機端預載 SQLite 資料庫；非原生環境則回傳記憶體資料庫。
 */
export async function openOfflineDatabase(): Promise<DbDatabase> {
  if (cachedDb) return cachedDb;

  if (!Capacitor.isNativePlatform()) {
    const mem = new MemoryGeoDb();
    await setSetting(mem, "data_version", BUNDLED_DATA_VERSION);
    await setSetting(mem, "auto_sync_mode", "wifi");
    cachedDb = mem;
    return mem;
  }

  const sqlite = new SQLiteConnection(CapacitorSQLite);
  const existsRes = await sqlite.isDatabase(DB_NAME);
  if (!existsRes.result) {
    await sqlite.copyFromAssets(false).catch(() => undefined);
  }

  const hasConn = await sqlite.isConnection(DB_NAME, false);
  const conn = hasConn.result
    ? await sqlite.retrieveConnection(DB_NAME, false)
    : await sqlite.createConnection(DB_NAME, false, "no-encryption", 1, false);

  await conn.open();
  const adapter = new CapacitorDbAdapter(conn);

  for (const stmt of SCHEMA_STATEMENTS) {
    await adapter.execute(stmt);
  }

  const ver = await getSetting(adapter, "data_version");
  if (!ver) {
    await setSetting(adapter, "data_version", BUNDLED_DATA_VERSION);
  }
  const syncMode = await getSetting(adapter, "auto_sync_mode");
  if (!syncMode) {
    await setSetting(adapter, "auto_sync_mode", "wifi");
  }

  cachedDb = adapter;
  return adapter;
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

export async function loadAllTownships(db: DbDatabase): Promise<TownshipRecord[]> {
  const res = await db.query(`SELECT city, district, lat, lng FROM townships`);
  return (res.values ?? []) as unknown as TownshipRecord[];
}

export async function findNearbyPlaces(
  db: DbDatabase,
  lat: number,
  lng: number,
  radiusM: number,
  categoryFilter: PlaceCategory | "all" = "all",
  limit = 60
): Promise<PlaceRecord[]> {
  const { latDeg, lngDeg } = bboxMarginDeg(radiusM);
  const params: unknown[] = [lat - latDeg, lat + latDeg, lng - lngDeg, lng + lngDeg];
  let sql = `SELECT id, place_key, name, category, city, district, address, summary, lat, lng, source, updated_at
             FROM places
             WHERE lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?`;
  if (categoryFilter !== "all") {
    sql += ` AND category = ?`;
    params.push(categoryFilter);
  }

  const res = await db.query(sql, params);
  const rows = (res.values ?? []) as unknown as PlaceRecord[];

  const matched: PlaceRecord[] = [];
  for (const r of rows) {
    const dist = Math.round(haversineDistanceM(lat, lng, Number(r.lat), Number(r.lng)));
    if (dist <= radiusM) {
      matched.push({ ...r, lat: Number(r.lat), lng: Number(r.lng), distanceM: dist });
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
    const likeVal = `%${keyword}%`;
    clauses.push(`(name LIKE ? OR city LIKE ? OR district LIKE ? OR address LIKE ?)`);
    params.push(likeVal, likeVal, likeVal, likeVal);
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

  let sql = `SELECT id, place_key, name, category, city, district, address, summary, lat, lng, source, updated_at
             FROM places
             WHERE ${clauses.join(" AND ")}`;

  if (hasCoords) {
    sql += ` ORDER BY ((lat - ?) * (lat - ?) + (lng - ?) * (lng - ?)) ASC`;
    params.push(opts.lat, opts.lat, opts.lng, opts.lng);
  }
  sql += ` LIMIT ?`;
  params.push(limit);

  const res = await db.query(sql, params);
  const rows = (res.values ?? []) as unknown as PlaceRecord[];

  if (!hasCoords) {
    return rows.map((r) => ({ ...r, lat: Number(r.lat), lng: Number(r.lng) }));
  }

  const withDist = rows.map((r) => ({
    ...r,
    lat: Number(r.lat),
    lng: Number(r.lng),
    distanceM: Math.round(
      haversineDistanceM(opts.lat!, opts.lng!, Number(r.lat), Number(r.lng))
    ),
  }));
  withDist.sort((a, b) => (a.distanceM ?? 0) - (b.distanceM ?? 0));
  return withDist;
}

/**
 * 原子性批次寫入圖資（嚴格保留 user_bookmarks 與個人筆記不受影響）。
 */
export async function upsertPlacesTransaction(
  db: DbDatabase,
  records: Omit<PlaceRecord, "id" | "distanceM">[]
): Promise<number> {
  if (!records.length) return 0;

  await db.execute("BEGIN TRANSACTION");
  let written = 0;
  try {
    for (const r of records) {
      await db.run(
        `INSERT OR REPLACE INTO places
         (place_key, name, category, city, district, address, summary, lat, lng, source, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          r.place_key,
          r.name,
          r.category,
          r.city,
          r.district,
          r.address,
          r.summary,
          r.lat,
          r.lng,
          r.source,
          r.updated_at,
        ]
      );
      written += 1;
    }
    await db.execute("COMMIT");
  } catch (err) {
    await db.execute("ROLLBACK").catch(() => undefined);
    throw err;
  }
  return written;
}

export async function toggleBookmark(
  db: DbDatabase,
  place: PlaceRecord
): Promise<boolean> {
  const existing = await db.query(`SELECT place_key FROM user_bookmarks`);
  const isSaved = (existing.values ?? []).some(
    (r) => String(r.place_key) === place.place_key
  );
  if (isSaved) {
    await db.run(`DELETE FROM user_bookmarks WHERE place_key = ?`, [place.place_key]);
    return false;
  }
  const now = new Date().toISOString();
  await db.run(
    `INSERT OR REPLACE INTO user_bookmarks
     (place_key, place_name, category, city, district, lat, lng, note, visited_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      place.place_key,
      place.name,
      place.category,
      place.city,
      place.district,
      place.lat,
      place.lng,
      "",
      now.slice(0, 10),
      now,
    ]
  );
  return true;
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
    `SELECT id, place_key, place_name, category, city, district, lat, lng, note, visited_at, created_at
     FROM user_bookmarks ORDER BY created_at DESC`
  );
  return (res.values ?? []) as unknown as BookmarkRecord[];
}

export async function getDatabaseStats(db: DbDatabase): Promise<{
  totalPlaces: number;
  byCategory: Record<string, number>;
  bookmarkCount: number;
  dataVersion: string;
  autoSyncMode: AutoSyncMode;
  lastSyncAt: string | null;
}> {
  const [catRes, bookmarks, ver, mode, lastSync] = await Promise.all([
    db.query(`SELECT category, COUNT(*) AS total FROM places GROUP BY category`),
    listBookmarks(db),
    getSetting(db, "data_version"),
    getAutoSyncMode(db),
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
    bookmarkCount: bookmarks.length,
    dataVersion: ver || BUNDLED_DATA_VERSION,
    autoSyncMode: mode,
    lastSyncAt: lastSync,
  };
}
