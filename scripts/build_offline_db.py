#!/usr/bin/env python3
"""將 GeoVoice 全台離線景點、補給與鄉鎮界線預編譯為 Capacitor SQLite 二進位資料庫。

輸出位置：public/assets/databases/geovoice_offline.db
（由 build-web.mjs 與 cap sync 複製進 Android assets/public/assets/databases/）
"""

from __future__ import annotations

import json
import math
import re
import sqlite3
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path
from typing import Any, Dict, List, Tuple

TAIWAN_CITIES = {
    "臺北市", "新北市", "基隆市", "桃園市", "新竹市", "新竹縣", "苗栗縣",
    "臺中市", "彰化縣", "南投縣", "雲林縣", "嘉義市", "嘉義縣",
    "臺南市", "高雄市", "屏東縣", "宜蘭縣", "花蓮縣", "臺東縣",
    "澎湖縣", "金門縣", "連江縣",
}
_ADDR_TRAILING_NUM_RE = re.compile(r"(?:路|街|道|段|巷|弄).*\d+(?:之\d+|-\d+)?$")


def format_address_display(address: str) -> str:
    trimmed = address.strip()
    if not trimmed:
        return ""
    if _ADDR_TRAILING_NUM_RE.search(trimmed):
        return f"{trimmed}號"
    return trimmed

ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT_DIR / "assets" / "data"
ATTRACTIONS_PATH = DATA_DIR / "attractions.json"
POIS_PATH = DATA_DIR / "pois.json"
TOWNSHIPS_PATH = DATA_DIR / "tw_townships.json"
VERSION_PATH = DATA_DIR / "data_version.json"
OUT_DB_PATH = ROOT_DIR / "public" / "assets" / "databases" / "geovoice_offline.db"


def load_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    with path.open("r", encoding="utf-8") as f:
        return json.load(f)


def resolve_nearest_township(
    lat: float, lng: float, townships: List[Dict[str, Any]]
) -> Tuple[str, str]:
    best_city = ""
    best_dist = ""
    best_score = float("inf")
    cos_lat = math.cos(math.radians(lat))
    for t in townships:
        dlat = lat - float(t["lat"])
        dlng = (lng - float(t["lng"])) * cos_lat
        score = dlat * dlat + dlng * dlng
        if score < best_score:
            best_score = score
            best_city = str(t["city"])
            best_dist = str(t["district"])
    return best_city, best_dist


def round_half_up_str(val: float, decimals: int = 4) -> str:
    quant = Decimal("1").scaleb(-decimals)
    return str(Decimal(str(val)).quantize(quant, rounding=ROUND_HALF_UP))


def build_place_key(cat: str, lat: float, lng: float, name: str) -> str:
    return f"{cat}|{round_half_up_str(lat, 4)}|{round_half_up_str(lng, 4)}|{name.strip()}"


def build_sqlite_db(out_path: Path = OUT_DB_PATH) -> Dict[str, int]:
    attractions: List[Dict[str, Any]] = load_json(ATTRACTIONS_PATH, [])
    pois: List[Dict[str, Any]] = load_json(POIS_PATH, [])
    townships: List[Dict[str, Any]] = load_json(TOWNSHIPS_PATH, [])
    version_info: Dict[str, Any] = load_json(
        VERSION_PATH, {"version": "2026.12.16", "updatedAt": "2026-12-16T05:10:00Z"}
    )
    data_version = str(version_info.get("version", "2026.12.16"))
    updated_at = str(version_info.get("updatedAt", "2026-12-16T05:10:00Z"))

    out_path.parent.mkdir(parents=True, exist_ok=True)
    if out_path.exists():
        out_path.unlink()

    conn = sqlite3.connect(str(out_path))
    try:
        cur = conn.cursor()
        cur.executescript(
            """
            PRAGMA journal_mode = DELETE;
            PRAGMA page_size = 4096;

            CREATE TABLE places (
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
            );

            CREATE TABLE townships (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                city TEXT NOT NULL,
                district TEXT NOT NULL,
                lat REAL NOT NULL,
                lng REAL NOT NULL
            );

            CREATE TABLE user_bookmarks (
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
            );

            CREATE TABLE app_settings (
                setting_key TEXT PRIMARY KEY,
                setting_value TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            """
        )

        cur.executemany(
            "INSERT INTO townships (city, district, lat, lng) VALUES (?, ?, ?, ?)",
            [
                (str(t["city"]), str(t["district"]), float(t["lat"]), float(t["lng"]))
                for t in townships
            ],
        )

        rows: List[Tuple[str, str, str, str, str, str, str, str, float, float, str, str]] = []
        seen_keys = set()

        def append_feed(items: List[Dict[str, Any]], source_name: str, legacy_poi: bool) -> None:
            for item in items:
                name = str(item.get("n", "")).strip()
                raw_cat = str(item.get("c", "convenience" if legacy_poi else "culture")).strip()
                cat = "convenience" if (legacy_poi and raw_cat == "market") else raw_cat
                lat = round(float(item["lat"]), 5)
                lng = round(float(item["lng"]), 5)
                if not name:
                    continue
                pkey = build_place_key(cat, lat, lng, name)
                if pkey in seen_keys:
                    continue
                seen_keys.add(pkey)

                fallback_city, fallback_district = resolve_nearest_township(lat, lng, townships)
                raw_city = str(item.get("ci") or "").strip().replace("台", "臺")
                osm_city = raw_city if raw_city in TAIWAN_CITIES else ""
                osm_dist = str(item.get("d") or "").strip()
                city = osm_city or fallback_city
                district = osm_dist or fallback_district
                branch = str(item.get("b") or "").strip()
                address = format_address_display(str(item.get("a") or ""))
                summary = str(item.get("s") or "").strip()

                rows.append((pkey, name, branch, cat, city, district, address, summary, lat, lng, source_name, updated_at))

        append_feed(attractions, "bundled_attractions", False)
        append_feed(pois, "bundled_pois", True)

        cur.executemany(
            """
            INSERT INTO places
            (place_key, name, branch, category, city, district, address, summary, lat, lng, source, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            rows,
        )

        cur.execute(
            "INSERT INTO app_settings (setting_key, setting_value, updated_at) VALUES (?, ?, ?)",
            ("data_version", data_version, updated_at),
        )
        cur.execute(
            "INSERT INTO app_settings (setting_key, setting_value, updated_at) VALUES (?, ?, ?)",
            ("auto_sync_mode", "wifi", updated_at),
        )

        cur.executescript(
            """
            CREATE INDEX idx_places_lat_lng ON places(lat, lng);
            CREATE INDEX idx_places_category ON places(category);
            CREATE INDEX idx_places_cat_lat_lng ON places(category, lat, lng);
            CREATE INDEX idx_places_name ON places(name);
            CREATE INDEX idx_places_branch ON places(branch);
            CREATE INDEX idx_places_city_district ON places(city, district);
            """
        )

        conn.commit()
        cur.execute("VACUUM")
        with_branch = sum(1 for r in rows if r[2])
        with_addr = sum(1 for r in rows if r[6])
        return {
            "places": len(rows),
            "withBranch": with_branch,
            "withAddress": with_addr,
            "townships": len(townships),
            "sizeBytes": out_path.stat().st_size,
        }
    finally:
        conn.close()


if __name__ == "__main__":
    stats = build_sqlite_db()
    print(
        f"預載 SQLite 資料庫建置完成：places={stats['places']} 筆（branch={stats['withBranch']}，address={stats['withAddress']}），townships={stats['townships']} 筆，檔案大小={stats['sizeBytes']} bytes（{OUT_DB_PATH}）。"
    )
