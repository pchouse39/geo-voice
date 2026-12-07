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
import ssl
import time
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

ROOT_DIR = Path(__file__).resolve().parent.parent
ASSETS_DATA_DIR = ROOT_DIR / "assets" / "data"
COMMUNITIES_PATH = ASSETS_DATA_DIR / "communities.json"
POIS_PATH = ASSETS_DATA_DIR / "pois.json"
VERSION_PATH = ASSETS_DATA_DIR / "version.json"
GEOCODE_CACHE_PATH = Path(__file__).resolve().parent / "geocode_cache.json"

LVR_ZIP_URL = "https://plvr.land.moi.gov.tw/Download?type=zip&fileName=lvr_landcsv.zip"
NOMINATIM_SEARCH_URL = "https://nominatim.openstreetmap.org/search"
OVERPASS_ENDPOINTS = [
    "https://overpass-api.de/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
]
TAIWAN_CITY_BBOXES: Dict[str, Tuple[str, str]] = {
    "taipei": ("臺北市", "24.960,121.457,25.210,121.665"),
    "newtaipei": ("新北市", "24.673,121.282,25.299,122.006"),
    "taoyuan": ("桃園市", "24.586,120.985,25.125,121.482"),
    "hsinchu": ("新竹縣市", "24.420,120.860,24.950,121.390"),
    "taichung": ("臺中市", "24.002,120.462,24.442,121.451"),
    "chiayi": ("嘉義縣市", "23.220,120.110,23.620,120.960"),
    "tainan": ("臺南市", "22.887,120.032,23.413,120.656"),
    "kaohsiung": ("高雄市", "22.470,120.175,23.471,121.050"),
}
USER_AGENT = "GeoVoice-ETL/2.0 (https://github.com/geovoice-app/geo-voice)"


def create_compatible_ssl_context() -> ssl.SSLContext:
    """建立相容台灣政府憑證鏈的 SSL Context（保留完整憑證與主機驗證，僅關閉 Python 3.13+ 嚴格 SKI 檢查）。"""
    ctx = ssl.create_default_context()
    verify_strict = getattr(ssl, "VERIFY_X509_STRICT", 0)
    if verify_strict:
        ctx.verify_flags &= ~verify_strict
    return ctx


SSL_CONTEXT = create_compatible_ssl_context()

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
        with urllib.request.urlopen(req, timeout=10, context=SSL_CONTEXT) as resp:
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
    二段式精準度地址降級 Nominatim Geocoding（搭配本地快取）：
    1. 台灣 {行政區} {路名} {社區簡稱}
    2. 台灣 {行政區} {路名}
    （不降級至純行政區中心點，避免 250m 比對產生空間誤判）
    """
    cache_key = f"{district}|{road}|{community_name}"
    if cache_key in cache:
        lat, lng = cache[cache_key]
        return lat, lng

    candidates = [
        f"台灣 {district} {road} {community_name}".strip(),
        f"台灣 {district} {road}".strip(),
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
        if not district or district.lower() in {
            "towns",
            "the villages and towns urban district",
        }:
            continue

        name = (
            row.get("建案名稱")
            or row.get("社區簡稱")
            or row.get("社區名稱")
            or ""
        ).strip()
        if not name or name in {"無", "-", "—"} or name.lower() == "build case":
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


def load_raw_communities(
    mode: str,
    local_path: Optional[str],
    file_prefixes: Optional[List[str]] = None,
) -> List[Dict[str, Any]]:
    """依 remote 或 local 模式讀取實價登錄 ZIP/CSV 並回傳清洗後清單。"""
    raw_bytes: Optional[bytes] = None
    records: List[Dict[str, Any]] = []

    if mode == "remote":
        req = urllib.request.Request(LVR_ZIP_URL, headers={"User-Agent": USER_AGENT})
        with urllib.request.urlopen(req, timeout=60, context=SSL_CONTEXT) as resp:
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
            if file_prefixes and not any(lower.startswith(p.lower()) for p in file_prefixes):
                continue
            with zf.open(member) as bin_file:
                text_stream = io.TextIOWrapper(bin_file, encoding="utf-8-sig", errors="replace")
                records.extend(extract_records_from_csv_stream(text_stream))

    return records


def fetch_osm_communities_by_city(city_key: str) -> List[Dict[str, Any]]:
    """從 Overpass API 依縣市範圍直接擷取既有住宅社區（自帶精確經緯度與樓層）。"""
    if city_key not in TAIWAN_CITY_BBOXES:
        raise ValueError(f"不支援的縣市代碼: {city_key}，可用：{', '.join(TAIWAN_CITY_BBOXES.keys())}")

    city_label, bbox = TAIWAN_CITY_BBOXES[city_key]
    query = (
        f"[out:json][timeout:45];"
        f"("
        f'nwr["building"~"^(apartments|residential)$"]["name"]({bbox});'
        f'nwr["building"="yes"]["building:levels"]["name"]({bbox});'
        f'nwr["landuse"="residential"]["name"]({bbox});'
        f");out center;"
    )
    payload = urllib.parse.urlencode({"data": query}).encode("utf-8")

    data = None
    for endpoint in OVERPASS_ENDPOINTS:
        req = urllib.request.Request(
            endpoint,
            data=payload,
            headers={
                "Content-Type": "application/x-www-form-urlencoded",
                "User-Agent": USER_AGENT,
                "Accept": "application/json",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=50, context=SSL_CONTEXT) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                break
        except Exception:
            continue

    if not isinstance(data, dict):
        print(f"警告：Overpass 節點目前皆無法取得 {city_label} 資料。")
        return []

    records: List[Dict[str, Any]] = []
    for el in data.get("elements", []):
        tags = el.get("tags") or {}
        name = (tags.get("name") or tags.get("name:zh") or "").strip()
        lat = el.get("lat") or (el.get("center") or {}).get("lat")
        lng = el.get("lon") or (el.get("center") or {}).get("lon")
        if not name or lat is None or lng is None:
            continue

        district = (tags.get("addr:district") or city_label).strip()
        road = (tags.get("addr:street") or tags.get("addr:full") or "").strip()
        floors: Optional[int] = None
        raw_levels = tags.get("building:levels")
        if raw_levels and str(raw_levels).isdigit():
            val = int(raw_levels)
            if 1 <= val <= 150:
                floors = val

        records.append({
            "id": f"osm-{el.get('type', 'n')}-{el.get('id')}",
            "name": name,
            "district": district,
            "road": road,
            "lat": round(float(lat), 6),
            "lng": round(float(lng), 6),
            "floors": floors,
            "builtYear": None,
        })

    return records


def fetch_osm_pois_by_city(city_key: str) -> List[Dict[str, Any]]:
    """從 Overpass API 依縣市範圍擷取超商、加油站、醫院與軌道站點（輕量離線備援用）。"""
    if city_key not in TAIWAN_CITY_BBOXES:
        raise ValueError(f"不支援的縣市代碼: {city_key}")

    city_label, bbox = TAIWAN_CITY_BBOXES[city_key]
    query = (
        f"[out:json][timeout:45];"
        f"("
        f'nwr["shop"="convenience"]({bbox});'
        f'nwr["amenity"~"^(fuel|hospital)$"]({bbox});'
        f'nwr["railway"~"^(station|halt)$"]["name"]({bbox});'
        f'nwr["station"~"^(subway|light_rail)$"]["name"]({bbox});'
        f");out center;"
    )
    payload = urllib.parse.urlencode({"data": query}).encode("utf-8")

    data = None
    for endpoint in OVERPASS_ENDPOINTS:
        req = urllib.request.Request(
            endpoint,
            data=payload,
            headers={
                "Content-Type": "application/x-www-form-urlencoded",
                "User-Agent": USER_AGENT,
                "Accept": "application/json",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=55, context=SSL_CONTEXT) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                break
        except Exception:
            continue

    if not isinstance(data, dict):
        print(f"警告：Overpass 節點目前皆無法取得 {city_label} 補給/熱點資料。")
        return []

    records: List[Dict[str, Any]] = []
    for el in data.get("elements", []):
        tags = el.get("tags") or {}
        lat = el.get("lat") or (el.get("center") or {}).get("lat")
        lng = el.get("lon") or (el.get("center") or {}).get("lon")
        if lat is None or lng is None:
            continue

        cat = ""
        default_name = ""
        if tags.get("railway") or tags.get("station"):
            cat = "transit"
        elif tags.get("amenity") == "hospital":
            cat = "hospital"
            default_name = "醫院"
        elif tags.get("amenity") == "fuel":
            cat = "fuel"
            default_name = "加油站"
        elif tags.get("shop") == "convenience":
            cat = "market"
            default_name = "便利商店"
        else:
            continue

        name = (tags.get("name") or tags.get("name:zh") or tags.get("brand") or default_name).strip()
        if not name:
            continue

        records.append({
            "n": name,
            "c": cat,
            "lat": round(float(lat), 5),
            "lng": round(float(lng), 5),
        })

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
    parser = argparse.ArgumentParser(description="GeoVoice 全台社區與實價登錄 ETL 工具")
    parser.add_argument("--mode", choices=["remote", "local", "osm", "osm-pois"], default="remote")
    parser.add_argument("--input", help="local 模式輸入的 .zip 或 .csv 路徑")
    parser.add_argument("--city", default="tainan", help="osm 模式縣市代碼（taipei,newtaipei,taoyuan,hsinchu,taichung,chiayi,tainan,kaohsiung,all）")
    parser.add_argument("--max-geocode", type=int, default=300, help="單次執行最多新增 Geocoding 筆數（避免超時）")
    parser.add_argument("--file-prefixes", help="僅處理指定縣市前綴（逗號分隔，例如 d_,e_,i_,q_）")
    args = parser.parse_args()

    prefixes = (
        [p.strip() for p in args.file_prefixes.split(",") if p.strip()]
        if args.file_prefixes
        else None
    )

    existing_list: List[Dict[str, Any]] = load_json(COMMUNITIES_PATH, [])
    version_info: Dict[str, Any] = load_json(
        VERSION_PATH, {"version": "2026.12.01", "updatedAt": "", "count": len(existing_list)}
    )
    geocode_cache: Dict[str, List[float]] = load_json(GEOCODE_CACHE_PATH, {})

    existing_by_key: Dict[str, Dict[str, Any]] = {}
    for item in existing_list:
        dedup_key = f"{round(float(item['lat']), 4)}|{round(float(item['lng']), 4)}|{item['name']}"
        if dedup_key not in existing_by_key:
            existing_by_key[dedup_key] = item

    new_count = 0

    if args.mode == "osm-pois":
        existing_pois: List[Dict[str, Any]] = load_json(POIS_PATH, [])
        poi_by_key: Dict[str, Dict[str, Any]] = {
            f"{p['c']}|{round(p['lat'], 4)}|{round(p['lng'], 4)}|{p['n']}": p
            for p in existing_pois
        }
        city_keys = (
            list(TAIWAN_CITY_BBOXES.keys())
            if args.city == "all"
            else [c.strip().lower() for c in args.city.split(",") if c.strip()]
        )
        added_pois = 0
        for ck in city_keys:
            for item in fetch_osm_pois_by_city(ck):
                pkey = f"{item['c']}|{round(item['lat'], 4)}|{round(item['lng'], 4)}|{item['n']}"
                if pkey not in poi_by_key:
                    poi_by_key[pkey] = item
                    added_pois += 1
        merged_pois = list(poi_by_key.values())
        POIS_PATH.parent.mkdir(parents=True, exist_ok=True)
        with POIS_PATH.open("w", encoding="utf-8") as f:
            json.dump(merged_pois, f, ensure_ascii=False, separators=(",", ":"))
        print(f"離線 POI ETL 完成：新增 {added_pois} 筆，總計 {len(merged_pois)} 筆（儲存至 {POIS_PATH.name}）。")
        return

    if args.mode == "osm":
        city_keys = (
            list(TAIWAN_CITY_BBOXES.keys())
            if args.city == "all"
            else [c.strip().lower() for c in args.city.split(",") if c.strip()]
        )
        for ck in city_keys:
            osm_records = fetch_osm_communities_by_city(ck)
            for item in osm_records:
                key = f"{round(float(item['lat']), 4)}|{round(float(item['lng']), 4)}|{item['name']}"
                if key in existing_by_key:
                    continue
                existing_by_key[key] = item
                new_count += 1
    else:
        raw_records = load_raw_communities(args.mode, args.input, prefixes)
        deduped: Dict[str, Dict[str, Any]] = {}
        for rec in raw_records:
            key = f"{rec['district']}|{rec['road']}|{rec['name']}"
            if key not in deduped:
                deduped[key] = rec
            else:
                if deduped[key]["floors"] is None and rec["floors"] is not None:
                    deduped[key]["floors"] = rec["floors"]
                if deduped[key]["builtYear"] is None and rec["builtYear"] is not None:
                    deduped[key]["builtYear"] = rec["builtYear"]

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
