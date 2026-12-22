export const DB_NAME = "geovoice_offline";
export const UPSERT_BATCH_SIZE = 75; // 75 * 12 = 900 params (< SQLite 999 limit)

export const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS places (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    place_key TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    branch TEXT NOT NULL DEFAULT '',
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
  `CREATE INDEX IF NOT EXISTS idx_places_cat_lat_lng ON places(category, lat, lng)`,
  `CREATE INDEX IF NOT EXISTS idx_places_name ON places(name)`,
  `CREATE INDEX IF NOT EXISTS idx_places_branch ON places(branch)`,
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
    branch TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL,
    city TEXT NOT NULL,
    district TEXT NOT NULL,
    address TEXT NOT NULL DEFAULT '',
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
