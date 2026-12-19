#!/usr/bin/env python3
"""GeoVoice 全台離線「文化景點」與「生活補給 POI」OpenStreetMap Overpass ETL 腳本。

涵蓋全台本島與離島共 20 個生活圈區塊，直接產出精簡化離線 JSON 備援：
- assets/data/attractions.json：古蹟、景點、廟宇、博物館、公園與傳統市場
- assets/data/pois.json：超商、加油站、醫院／診所與軌道車站
"""

from __future__ import annotations

import argparse
import datetime
import json
import ssl
import urllib.parse
import urllib.request
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

ROOT_DIR = Path(__file__).resolve().parent.parent
POIS_PATH = ROOT_DIR / "assets" / "data" / "pois.json"
ATTRACTIONS_PATH = ROOT_DIR / "assets" / "data" / "attractions.json"
DATA_VERSION_PATH = ROOT_DIR / "assets" / "data" / "data_version.json"

OVERPASS_ENDPOINTS = [
    "https://overpass-api.de/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
]

TAIWAN_CITY_BBOXES: Dict[str, Tuple[str, str]] = {
    "taipei": ("臺北市", "24.960,121.457,25.210,121.665"),
    "newtaipei": ("新北市", "24.673,121.282,25.299,122.006"),
    "keelung": ("基隆市", "25.060,121.640,25.200,121.825"),
    "taoyuan": ("桃園市", "24.586,120.985,25.125,121.482"),
    "hsinchu": ("新竹縣市", "24.420,120.860,24.950,121.390"),
    "miaoli": ("苗栗縣", "24.280,120.610,24.750,121.260"),
    "taichung": ("臺中市", "24.002,120.462,24.442,121.451"),
    "changhua": ("彰化縣", "23.780,120.260,24.190,120.680"),
    "nantou": ("南投縣", "23.430,120.610,24.260,121.350"),
    "yunlin": ("雲林縣", "23.510,120.110,23.840,120.730"),
    "chiayi": ("嘉義縣市", "23.220,120.110,23.620,120.960"),
    "tainan": ("臺南市", "22.887,120.032,23.413,120.656"),
    "kaohsiung": ("高雄市", "22.470,120.175,23.471,121.050"),
    "pingtung": ("屏東縣", "21.880,120.340,22.890,120.910"),
    "yilan": ("宜蘭縣", "24.300,121.330,24.990,122.010"),
    "hualien": ("花蓮縣", "23.090,121.020,24.370,121.770"),
    "taitung": ("臺東縣", "22.000,120.730,23.450,121.620"),
    "penghu": ("澎湖縣", "23.180,119.300,23.820,119.730"),
    "kinmen": ("金門縣", "24.370,118.200,24.540,118.490"),
    "lienchiang": ("連江縣", "25.930,119.900,26.400,120.550"),
}

USER_AGENT = "GeoVoice-ETL/2.2 (https://github.com/pchouse39/geo-voice)"


def create_compatible_ssl_context() -> ssl.SSLContext:
    ctx = ssl.create_default_context()
    verify_strict = getattr(ssl, "VERIFY_X509_STRICT", 0)
    if verify_strict:
        ctx.verify_flags &= ~verify_strict
    return ctx


SSL_CONTEXT = create_compatible_ssl_context()


def load_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    with path.open("r", encoding="utf-8") as f:
        return json.load(f)


def query_overpass(query: str, city_label: str, kind_label: str) -> Optional[Dict[str, Any]]:
    payload = urllib.parse.urlencode({"data": query}).encode("utf-8")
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
                if isinstance(data, dict):
                    return data
        except Exception:
            continue
    print(f"警告：Overpass 節點目前皆無法取得 {city_label} {kind_label} 資料。")
    return None


def classify_poi_tags(tags: Dict[str, str]) -> Tuple[Optional[str], str]:
    """將 Overpass 生活補給與交通標籤歸類為 convenience / fuel / hospital / transit。"""
    name = (tags.get("name") or tags.get("name:zh") or tags.get("brand") or "").strip()
    if tags.get("shop") == "convenience":
        return "convenience", name or "便利商店"
    if tags.get("amenity") == "fuel":
        return "fuel", name or "加油站"
    if tags.get("amenity") == "hospital":
        return "hospital", name or "醫院"
    if tags.get("railway") or tags.get("station"):
        if not name:
            return None, ""
        return "transit", name
    return None, ""


def classify_attraction_tags(tags: Dict[str, str]) -> Tuple[Optional[str], str]:
    """將 Overpass 觀光文化與公園市場標籤歸類為 culture / park / market。"""
    name = (tags.get("name") or tags.get("name:zh") or "").strip()
    if not name:
        return None, ""
    if tags.get("leisure") == "park":
        return "park", name
    if tags.get("amenity") == "marketplace":
        return "market", name
    if (
        tags.get("historic")
        or tags.get("tourism")
        or tags.get("amenity") in ("place_of_worship", "arts_centre", "theatre")
    ):
        return "culture", name
    return None, ""


def fetch_osm_pois_by_city(city_key: str) -> List[Dict[str, Any]]:
    """從 Overpass API 依縣市範圍擷取超商、加油站、醫院與軌道車站。"""
    if city_key not in TAIWAN_CITY_BBOXES:
        raise ValueError(f"不支援的縣市代碼: {city_key}")

    city_label, bbox = TAIWAN_CITY_BBOXES[city_key]
    query = (
        f"[out:json][timeout:45];"
        f"("
        f'nwr["shop"="convenience"]({bbox});'
        f'nwr["amenity"="fuel"]({bbox});'
        f'nwr["amenity"="hospital"]["name"]({bbox});'
        f'nwr["railway"~"^(station|halt|subway_entrance)$"]["name"]({bbox});'
        f'nwr["station"~"^(subway|light_rail)$"]["name"]({bbox});'
        f");out center;"
    )
    data = query_overpass(query, city_label, "生活補給 POI")
    if not data:
        return []

    records: List[Dict[str, Any]] = []
    for el in data.get("elements", []):
        tags = el.get("tags") or {}
        lat = el.get("lat")
        if lat is None:
            lat = (el.get("center") or {}).get("lat")
        lng = el.get("lon")
        if lng is None:
            lng = (el.get("center") or {}).get("lon")
        if lat is None or lng is None:
            continue

        cat, name = classify_poi_tags(tags)
        if not cat or not name:
            continue

        records.append({
            "n": name,
            "c": cat,
            "lat": round(float(lat), 5),
            "lng": round(float(lng), 5),
        })
    return records


def fetch_osm_attractions_by_city(city_key: str) -> List[Dict[str, Any]]:
    """從 Overpass API 依縣市範圍擷取古蹟、景點、廟宇、博物館、公園與傳統市場。"""
    if city_key not in TAIWAN_CITY_BBOXES:
        raise ValueError(f"不支援的縣市代碼: {city_key}")

    city_label, bbox = TAIWAN_CITY_BBOXES[city_key]
    query = (
        f"[out:json][timeout:45];"
        f"("
        f'nwr["historic"]["name"]({bbox});'
        f'nwr["tourism"~"^(attraction|museum|monument|memorial|viewpoint|artwork|theme_park)$"]["name"]({bbox});'
        f'nwr["amenity"~"^(place_of_worship|marketplace|arts_centre|theatre)$"]["name"]({bbox});'
        f'nwr["leisure"="park"]["name"]({bbox});'
        f");out center;"
    )
    data = query_overpass(query, city_label, "文化景點")
    if not data:
        return []

    records: List[Dict[str, Any]] = []
    for el in data.get("elements", []):
        tags = el.get("tags") or {}
        lat = el.get("lat")
        if lat is None:
            lat = (el.get("center") or {}).get("lat")
        lng = el.get("lon")
        if lng is None:
            lng = (el.get("center") or {}).get("lon")
        if lat is None or lng is None:
            continue

        cat, name = classify_attraction_tags(tags)
        if not cat or not name:
            continue

        records.append({
            "n": name,
            "c": cat,
            "lat": round(float(lat), 5),
            "lng": round(float(lng), 5),
        })
    return records


def _build_compact_key(item: Dict[str, Any]) -> str:
    quant = Decimal("0.0001")
    r_lat = Decimal(str(float(item["lat"]))).quantize(quant, rounding=ROUND_HALF_UP)
    r_lng = Decimal(str(float(item["lng"]))).quantize(quant, rounding=ROUND_HALF_UP)
    return f"{item['c']}|{r_lat}|{r_lng}|{str(item['n']).strip()}"


def merge_compact_records(
    existing: List[Dict[str, Any]],
    incoming: List[Dict[str, Any]],
) -> Tuple[List[Dict[str, Any]], int]:
    by_key: Dict[str, Dict[str, Any]] = {
        _build_compact_key(item): item for item in existing
    }
    added = 0
    for item in incoming:
        key = _build_compact_key(item)
        if key not in by_key:
            by_key[key] = item
            added += 1
    return list(by_key.values()), added


def bump_data_version(current_version: str) -> str:
    today = datetime.datetime.now(datetime.timezone.utc).strftime("%Y.%m.%d")
    if current_version == today:
        return f"{today}.1"
    if current_version.startswith(f"{today}."):
        tail = current_version.split(".")[-1]
        if tail.isdigit():
            return f"{today}.{int(tail) + 1}"
        return f"{today}.1"
    return today


def update_data_manifest(attractions_count: int, pois_count: int) -> None:
    current = load_json(DATA_VERSION_PATH, {"version": "2026.12.16"})
    next_version = bump_data_version(str(current.get("version", "")))
    manifest = {
        "version": next_version,
        "updatedAt": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "attractionsCount": attractions_count,
        "poisCount": pois_count,
    }
    DATA_VERSION_PATH.parent.mkdir(parents=True, exist_ok=True)
    with DATA_VERSION_PATH.open("w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)
        f.write("\n")
    print(f"資料版本清單已更新至 {next_version}（景點 {attractions_count} 筆、補給 {pois_count} 筆）。", flush=True)


def run_attractions(city_keys: List[str]) -> Tuple[int, int]:
    existing: List[Dict[str, Any]] = load_json(ATTRACTIONS_PATH, [])
    incoming: List[Dict[str, Any]] = []
    for ck in city_keys:
        incoming.extend(fetch_osm_attractions_by_city(ck))
    merged, added = merge_compact_records(existing, incoming)
    ATTRACTIONS_PATH.parent.mkdir(parents=True, exist_ok=True)
    with ATTRACTIONS_PATH.open("w", encoding="utf-8") as f:
        json.dump(merged, f, ensure_ascii=False, separators=(",", ":"))
    print(f"離線文化景點 ETL 完成：新增 {added} 筆，總計 {len(merged)} 筆（儲存至 {ATTRACTIONS_PATH.name}）。", flush=True)
    return added, len(merged)


def run_pois(city_keys: List[str]) -> Tuple[int, int]:
    existing: List[Dict[str, Any]] = load_json(POIS_PATH, [])
    incoming: List[Dict[str, Any]] = []
    for ck in city_keys:
        incoming.extend(fetch_osm_pois_by_city(ck))
    merged, added = merge_compact_records(existing, incoming)
    POIS_PATH.parent.mkdir(parents=True, exist_ok=True)
    with POIS_PATH.open("w", encoding="utf-8") as f:
        json.dump(merged, f, ensure_ascii=False, separators=(",", ":"))
    print(f"離線生活補給 POI ETL 完成：新增 {added} 筆，總計 {len(merged)} 筆（儲存至 {POIS_PATH.name}）。", flush=True)
    return added, len(merged)


def main() -> None:
    parser = argparse.ArgumentParser(description="GeoVoice 全台文化景點與生活補給 OSM ETL 工具")
    parser.add_argument(
        "--mode",
        choices=["osm-attractions", "osm-pois", "all"],
        default="all",
    )
    parser.add_argument(
        "--city",
        default="all",
        help="縣市代碼（逗號分隔，或 all 代表全台 20 區）",
    )
    args = parser.parse_args()

    city_keys = (
        list(TAIWAN_CITY_BBOXES.keys())
        if args.city == "all"
        else [c.strip().lower() for c in args.city.split(",") if c.strip()]
    )

    total_added = 0
    attr_count = len(load_json(ATTRACTIONS_PATH, []))
    poi_count = len(load_json(POIS_PATH, []))

    if args.mode in ("osm-attractions", "all"):
        added_attr, attr_count = run_attractions(city_keys)
        total_added += added_attr
    if args.mode in ("osm-pois", "all"):
        added_poi, poi_count = run_pois(city_keys)
        total_added += added_poi

    if total_added > 0 or not DATA_VERSION_PATH.exists():
        update_data_manifest(attr_count, poi_count)


if __name__ == "__main__":
    main()
