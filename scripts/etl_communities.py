#!/usr/bin/env python3
"""
GeoVoice 內政部實價登錄社區資料 ETL 腳本
支援 --mode remote（自動下載 lvr_landcsv.zip）與 --mode local（讀取本地壓縮檔或 CSV）。
"""

import argparse
import csv
import datetime
import hashlib
import io
import json
import os
import re
import time
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

ROOT_DIR = Path(__file__).resolve().parent.parent
ASSETS_DATA_DIR = ROOT_DIR / "assets" / "data"
COMMUNITIES_PATH = ASSETS_DATA_DIR / "communities.json"
VERSION_PATH = ASSETS_DATA_DIR / "version.json"
GEOCODE_CACHE_PATH = Path(__file__).resolve().parent / "geocode_cache.json"

LVR_ZIP_URL = "https://plvr.land.moi.gov.tw/Download?type=zip&fileName=lvr_landcsv.zip"
NOMINATIM_SEARCH_URL = "https://nominatim.openstreetmap.org/search"
USER_AGENT = "GeoVoice-ETL/2.0 (https://github.com/geovoice-app/geo-voice)"

CN_NUM_MAP = {
    "零": 0, "〇": 0, "一": 1, "二": 2, "兩": 2, "三": 3, "四": 4,
    "五": 5, "六": 6, "七": 7, "八": 8, "九": 9,
}


def parse_chinese_floors(raw: str) -> Optional[int]:
    """將「十五層」、「28層」或純數字轉換為整數樓層數。"""
    if not raw:
        return None
    cleaned = raw.strip().replace("層", "").replace("樓", "")
    if cleaned.isdigit():
        val = int(cleaned)
        return val if 1 <= val <= 150 else None

    if "十" in cleaned or any(ch in CN_NUM_MAP for ch in cleaned):
        total = 0
        if "百" in cleaned:
            parts = cleaned.split("百", 1)
            total += CN_NUM_MAP.get(parts[0], 1) * 100
            cleaned = parts[1]
        if "十" in cleaned:
            parts = cleaned.split("十", 1)
            tens = CN_NUM_MAP.get(parts[0], 1) if parts[0] else 1
            ones = CN_NUM_MAP.get(parts[1], 0) if parts[1] else 0
            total += tens * 10 + ones
        elif cleaned:
            total += CN_NUM_MAP.get(cleaned, 0)
        return total if 1 <= total <= 150 else None

    return None


def parse_roc_built_year(raw: str) -> Optional[int]:
    """將民國建築完成年月（如 1010512 或 09803）轉為西元年。"""
    if not raw:
        return None
    digits = re.sub(r"\D", "", raw.strip())
    if len(digits) < 5:
        return None
    roc_year = int(digits[:-4]) if len(digits) >= 7 else int(digits[:3])
    if roc_year <= 0 or roc_year > 200:
        return None
    ad_year = roc_year + 1911
    current_year = datetime.datetime.now(datetime.timezone.utc).year
    return ad_year if 1945 <= ad_year <= current_year + 5 else None


def strip_house_number(address: str) -> str:
    """去除土地位置建物門牌中的門牌號碼，保留路/街/段/巷/弄名稱。"""
    if not address:
        return ""
    addr = address.strip()
    # 移除「123號」、「123之1號」、「123~125號」及其後樓層文字
    addr = re.sub(r"\d+(?:[-之~～]\d+)?號.*$", "", addr)
    # 若仍有尾端純數字或弄號殘留，進一步清理
    addr = re.sub(r"\d+弄$", "", addr)
    return addr.strip()


def load_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    with path.open("r", encoding="utf-8") as f:
        return json.load(f)


def save_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.write("\n")


def nominatim_query(query_text: str) -> Optional[Tuple[float, float]]:
    """呼叫 Nominatim 查詢單筆地址經緯度，遵守 1 req/sec 速率限制。"""
    params = urllib.parse.urlencode({
        "q": query_text,
        "format": "json",
        "limit": 1,
        "countrycodes": "tw",
    })
    url = f"{NOMINATIM_SEARCH_URL}?{params}"
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    time.sleep(1.1)
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            items = json.loads(resp.read().decode("utf-8"))
            if isinstance(items, list) and len(items) > 0:
                return float(items[0]["lat"]), float(items[0]["lon"])
    except Exception:
        return None
    return None


def geocode_three_tier(
    district: str,
    road: str,
    community_name: str,
    cache: Dict[str, List[float]],
) -> Optional[Tuple[float, float]]:
    """
    三段式地址降級 Nominatim Geocoding（搭配本地快取）：
    1. 台灣 {行政區} {路名} {社區簡稱}
    2. 台灣 {行政區} {路名}
    3. 台灣 {行政區}
    """
    cache_key = f"{district}|{road}|{community_name}"
    if cache_key in cache:
        lat, lng = cache[cache_key]
        return lat, lng

    candidates = [
        f"台灣 {district} {road} {community_name}".strip(),
        f"台灣 {district} {road}".strip(),
        f"台灣 {district}".strip(),
    ]

    for query in candidates:
        if not query or query == "台灣":
            continue
        coords = nominatim_query(query)
        if coords is not None:
            cache[cache_key] = [round(coords[0], 6), round(coords[1], 6)]
            return cache[cache_key][0], cache[cache_key][1]

    return None


def extract_records_from_csv_stream(text_stream: io.TextIOBase) -> List[Dict[str, Any]]:
    """從單一實價登錄 CSV 串流清洗社區建案資料。"""
    reader = csv.DictReader(text_stream)
    extracted: List[Dict[str, Any]] = []

    for row in reader:
        district = (row.get("鄉鎮市區") or "").strip()
        # 跳過第二行英文欄位說明列
        if not district or district.lower() == "towns":
            continue

        name = (row.get("社區簡稱") or row.get("社區名稱") or "").strip()
        if not name or name in {"無", "-", "—"}:
            continue

        raw_addr = (row.get("土地位置建物門牌") or "").strip()
        road = strip_house_number(raw_addr)
        if not road:
            continue

        floors = parse_chinese_floors(row.get("總樓層數") or "")
        built_year = parse_roc_built_year(row.get("建築完成年月") or "")

        extracted.append({
            "name": name,
            "district": district,
            "road": road,
            "floors": floors,
            "builtYear": built_year,
        })

    return extracted


def load_raw_communities(mode: str, local_path: Optional[str]) -> List[Dict[str, Any]]:
    """依 remote 或 local 模式讀取實價登錄 ZIP/CSV 並回傳清洗後清單。"""
    raw_bytes: Optional[bytes] = None
    records: List[Dict[str, Any]] = []

    if mode == "remote":
        req = urllib.request.Request(LVR_ZIP_URL, headers={"User-Agent": USER_AGENT})
        with urllib.request.urlopen(req, timeout=60) as resp:
            raw_bytes = resp.read()
    elif mode == "local":
        if not local_path:
            raise ValueError("--mode local 必須指定 --input 檔案路徑")
        p = Path(local_path)
        if not p.exists():
            raise FileNotFoundError(f"找不到本地檔案: {p}")
        if p.suffix.lower() == ".csv":
            with p.open("r", encoding="utf-8-sig", errors="replace") as f:
                return extract_records_from_csv_stream(f)
        raw_bytes = p.read_bytes()
    else:
        raise ValueError(f"不支援的模式: {mode}")

    with zipfile.ZipFile(io.BytesIO(raw_bytes)) as zf:
        for member in zf.namelist():
            # 只處理不動產買賣 / 預售屋之主檔 (*_lvr_land_a.csv, *_lvr_land_b.csv)
            lower = member.lower()
            if not (lower.endswith("_lvr_land_a.csv") or lower.endswith("_lvr_land_b.csv")):
                continue
            with zf.open(member) as bin_file:
                text_stream = io.TextIOWrapper(bin_file, encoding="utf-8-sig", errors="replace")
                records.extend(extract_records_from_csv_stream(text_stream))

    return records


def bump_version(current_version: str) -> str:
    today = datetime.datetime.now(datetime.timezone.utc).strftime("%Y.%m.%d")
    if current_version == today:
        return f"{today}.1"
    if current_version.startswith(f"{today}."):
        suffix = int(current_version.split(".")[-1]) + 1
        return f"{today}.{suffix}"
    return today


def main() -> None:
    parser = argparse.ArgumentParser(description="GeoVoice 內政部實價登錄 ETL 工具")
    parser.add_argument("--mode", choices=["remote", "local"], default="remote")
    parser.add_argument("--input", help="local 模式輸入的 .zip 或 .csv 路徑")
    parser.add_argument("--max-geocode", type=int, default=120, help="單次執行最多新增 Geocoding 筆數（避免超時）")
    args = parser.parse_args()

    existing_list: List[Dict[str, Any]] = load_json(COMMUNITIES_PATH, [])
    version_info: Dict[str, Any] = load_json(
        VERSION_PATH, {"version": "2026.12.01", "updatedAt": "", "count": len(existing_list)}
    )
    geocode_cache: Dict[str, List[float]] = load_json(GEOCODE_CACHE_PATH, {})

    existing_by_key: Dict[str, Dict[str, Any]] = {
        f"{item['district']}|{item['road']}|{item['name']}": item
        for item in existing_list
    }

    raw_records = load_raw_communities(args.mode, args.input)
    deduped: Dict[str, Dict[str, Any]] = {}
    for rec in raw_records:
        key = f"{rec['district']}|{rec['road']}|{rec['name']}"
        if key not in deduped:
            deduped[key] = rec
        else:
            # 補齊樓層與完工年
            if deduped[key]["floors"] is None and rec["floors"] is not None:
                deduped[key]["floors"] = rec["floors"]
            if deduped[key]["builtYear"] is None and rec["builtYear"] is not None:
                deduped[key]["builtYear"] = rec["builtYear"]

    new_count = 0
    geocoded_this_run = 0

    for key, rec in deduped.items():
        if key in existing_by_key:
            continue
        if geocoded_this_run >= args.max_geocode:
            break

        coords = geocode_three_tier(rec["district"], rec["road"], rec["name"], geocode_cache)
        geocoded_this_run += 1
        if coords is None:
            continue

        uid = hashlib.sha1(key.encode("utf-8")).hexdigest()[:12]
        existing_by_key[key] = {
            "id": f"lvr-{uid}",
            "name": rec["name"],
            "district": rec["district"],
            "road": rec["road"],
            "lat": coords[0],
            "lng": coords[1],
            "floors": rec["floors"],
            "builtYear": rec["builtYear"],
        }
        new_count += 1

    save_json(GEOCODE_CACHE_PATH, geocode_cache)

    if new_count > 0:
        merged_list = list(existing_by_key.values())
        save_json(COMMUNITIES_PATH, merged_list)
        new_ver = bump_version(version_info.get("version", "2026.12.01"))
        save_json(
            VERSION_PATH,
            {
                "version": new_ver,
                "updatedAt": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                "count": len(merged_list),
            },
        )
        print(f"ETL 完成：新增 {new_count} 筆建案，版本更新為 {new_ver}（總計 {len(merged_list)} 筆）。")
    else:
        print(f"ETL 完成：無新增建案（維持版本 {version_info.get('version')}）。")


if __name__ == "__main__":
    main()
