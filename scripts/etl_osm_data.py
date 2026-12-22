#!/usr/bin/env python3
"""GeoVoice 全台離線「文化景點」與「生活補給 POI」OpenStreetMap Overpass ETL 腳本。

涵蓋全台本島與離島共 20 個生活圈區塊，直接產出精簡化離線 JSON 備援：
- assets/data/attractions.json：古蹟、景點、廟宇、博物館、公園與傳統市場
- assets/data/pois.json：超商、加油站、醫院／診所與軌道車站

精簡鍵名：
- n: 名稱 (name)
- c: 分類 (category)
- lat / lng: 座標 (小數點 5 位)
- b: 可選，門市／分站名 (branch)
- a: 可選，路名＋門牌 (addr:street + addr:housenumber)
- d: 可選，行政區 (addr:district / addr:suburb)
- ci: 可選，縣市 (addr:city)
"""

from __future__ import annotations

import argparse
import datetime
import json
import re
import ssl
import time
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
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://overpass-api.de/api/interpreter",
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

USER_AGENT = "GeoVoice-ETL/3.4 (https://github.com/pchouse39/geo-voice)"

TAIWAN_CITIES = {
    "臺北市", "新北市", "基隆市", "桃園市", "新竹市", "新竹縣", "苗栗縣",
    "臺中市", "彰化縣", "南投縣", "雲林縣", "嘉義市", "嘉義縣",
    "臺南市", "高雄市", "屏東縣", "宜蘭縣", "花蓮縣", "臺東縣",
    "澎湖縣", "金門縣", "連江縣",
}

TRANSIT_EXIT_RE = re.compile(r"^\d+號?(?:出)?入口$|^出入口\d*$|^出口\d*$|^[A-Z]?\d+出口$|\d+號出口$")

BRAND_NORM: Dict[Tuple[str, str], str] = {
    ("fuel", "CPC"): "台灣中油",
    ("fuel", "中油"): "台灣中油",
    ("fuel", "中油加油站"): "台灣中油",
    ("convenience", "OK"): "OK超商",
    ("convenience", "OK便利商店"): "OK超商",
    ("convenience", "全家"): "全家便利商店",
}

ALLOWED_TOURISM_REGEX = "^(attraction|museum|monument|memorial|viewpoint|artwork|theme_park)$"
ALLOWED_TOURISM_SET = {"attraction", "museum", "monument", "memorial", "viewpoint", "artwork", "theme_park"}

_HISTORIC_LABELS = {
    "monument": "歷史紀念碑／古蹟",
    "memorial": "紀念設施",
    "castle": "城堡／古城",
    "ruins": "歷史遺址",
    "archaeological_site": "考古遺址",
    "building": "歷史建築",
    "shrine": "神社遺蹟",
}
_TOURISM_LABELS = {
    "museum": "博物館／展館",
    "attraction": "觀光景點",
    "viewpoint": "觀景台",
    "artwork": "公共藝術",
    "theme_park": "主題園區",
    "monument": "紀念地標",
    "memorial": "紀念館／碑",
}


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
        for attempt in range(2):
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
                with urllib.request.urlopen(req, timeout=95, context=SSL_CONTEXT) as resp:
                    data = json.loads(resp.read().decode("utf-8"))
                    if isinstance(data, dict) and isinstance(data.get("elements"), list):
                        return data
            except Exception as exc:
                print(f"重試提示：{city_label} {kind_label} ({endpoint}, attempt={attempt + 1}): {exc}", flush=True)
                time.sleep(2.0 * (attempt + 1))
    print(f"警告：Overpass 節點目前皆無法取得 {city_label} {kind_label} 資料。", flush=True)
    return None


def classify_poi_tags(tags: Dict[str, str]) -> Tuple[Optional[str], str]:
    """將 Overpass 生活補給與交通標籤歸類為 convenience / fuel / hospital / transit。"""
    raw_name = (tags.get("name") or tags.get("name:zh") or tags.get("brand") or "").strip()
    if tags.get("shop") == "convenience":
        name = raw_name or "便利商店"
        return "convenience", BRAND_NORM.get(("convenience", name), name)
    if tags.get("amenity") == "fuel":
        name = raw_name or "加油站"
        return "fuel", BRAND_NORM.get(("fuel", name), name)
    if tags.get("amenity") == "hospital":
        return "hospital", raw_name or "醫院"
    if (
        tags.get("railway") in ("station", "halt")
        or tags.get("station") in ("subway", "light_rail")
    ):
        if not raw_name or TRANSIT_EXIT_RE.search(raw_name):
            return None, ""
        return "transit", raw_name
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
        or tags.get("tourism") in ALLOWED_TOURISM_SET
        or tags.get("amenity") in ("place_of_worship", "arts_centre", "theatre")
    ):
        return "culture", name
    return None, ""


def build_tag_summary(tags: Dict[str, str]) -> str:
    desc = (tags.get("description") or "").strip()
    if desc:
        return desc[:100]
    parts: List[str] = []
    hist = (tags.get("historic") or "").strip()
    tour = (tags.get("tourism") or "").strip()
    amen = (tags.get("amenity") or "").strip()
    if hist in _HISTORIC_LABELS:
        parts.append(_HISTORIC_LABELS[hist])
    elif tour in _TOURISM_LABELS:
        parts.append(_TOURISM_LABELS[tour])
    elif amen == "place_of_worship":
        parts.append("宗教廟宇／教堂")
    elif amen == "arts_centre":
        parts.append("藝文中心")
    elif amen == "theatre":
        parts.append("展演劇場")
    elif amen == "hospital" and tags.get("emergency") == "yes":
        parts.append("附設急診服務")
    deity = (tags.get("deity") or "").strip()
    if deity:
        parts.append(f"主祀 {deity}")
    return " · ".join(parts)[:100]


def extract_location_extras(tags: Dict[str, str], name: str) -> Dict[str, str]:
    """從 OSM tags 擷取精簡可選位置資訊：b(門市)、a(路名門牌)、d(行政區)、ci(縣市)。"""
    extras: Dict[str, str] = {}
    branch = ""
    for key in ("branch", "name:branch", "operator:branch", "addr:housename", "official_name", "alt_name"):
        cand = (tags.get(key) or "").strip()
        if not cand or cand == name or cand in name:
            continue
        if key in ("official_name", "alt_name") and not any(
            tok in cand for tok in ("門市", "店", "站", "講堂", "教會", "分館")
        ):
            continue
        if key == "addr:housename" and not any(tok in cand for tok in ("門市", "店")):
            continue
        branch = cand
        break
    if branch:
        extras["b"] = branch[:48]

    street = (tags.get("addr:street") or "").strip()
    housenumber = (tags.get("addr:housenumber") or "").strip()
    if street or housenumber:
        addr = f"{street}{housenumber}" if street else housenumber
        if addr:
            extras["a"] = addr[:80]

    district = (tags.get("addr:district") or tags.get("addr:suburb") or "").strip()
    if district:
        extras["d"] = district[:24]

    city = (tags.get("addr:city") or "").strip().replace("台", "臺")
    if city in TAIWAN_CITIES:
        extras["ci"] = city[:24]

    summary = build_tag_summary(tags)
    if summary:
        extras["s"] = summary

    return extras


def _build_record(name: str, cat: str, lat: float, lng: float, tags: Dict[str, str]) -> Dict[str, Any]:
    rec: Dict[str, Any] = {
        "n": name,
        "c": cat,
        "lat": round(float(lat), 5),
        "lng": round(float(lng), 5),
    }
    rec.update(extract_location_extras(tags, name))
    return rec


def fetch_osm_pois_by_city(city_key: str) -> List[Dict[str, Any]]:
    """從 Overpass API 依縣市範圍擷取超商、加油站、醫院與軌道車站（含門市與地址）。"""
    if city_key not in TAIWAN_CITY_BBOXES:
        raise ValueError(f"不支援的縣市代碼: {city_key}")

    city_label, bbox = TAIWAN_CITY_BBOXES[city_key]
    query = (
        f"[out:json][timeout:50];"
        f"("
        f'nwr["shop"="convenience"]({bbox});'
        f'nwr["amenity"="fuel"]({bbox});'
        f'nwr["amenity"="hospital"]["name"]({bbox});'
        f'nwr["railway"~"^(station|halt)$"]["name"]({bbox});'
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

        records.append(_build_record(name, cat, float(lat), float(lng), tags))
    return records


def fetch_osm_attractions_by_city(city_key: str) -> List[Dict[str, Any]]:
    """從 Overpass API 依縣市範圍擷取古蹟、景點、廟宇、博物館、公園與傳統市場（含地址）。"""
    if city_key not in TAIWAN_CITY_BBOXES:
        raise ValueError(f"不支援的縣市代碼: {city_key}")

    city_label, bbox = TAIWAN_CITY_BBOXES[city_key]
    query = (
        f"[out:json][timeout:50];"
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

        records.append(_build_record(name, cat, float(lat), float(lng), tags))
    return records


def _build_compact_key(item: Dict[str, Any]) -> str:
    quant = Decimal("0.0001")
    r_lat = Decimal(str(float(item["lat"]))).quantize(quant, rounding=ROUND_HALF_UP)
    r_lng = Decimal(str(float(item["lng"]))).quantize(quant, rounding=ROUND_HALF_UP)
    return f"{item['c']}|{r_lat}|{r_lng}|{str(item['n']).strip()}"


def merge_compact_records(
    existing: List[Dict[str, Any]],
    incoming: List[Dict[str, Any]],
) -> Tuple[List[Dict[str, Any]], int, int]:
    """合併新舊精簡紀錄：除新增點位外，亦會將新抓到的 b/a/d/ci 欄位非破壞性補回既有紀錄。"""
    by_key: Dict[str, Dict[str, Any]] = {
        _build_compact_key(item): dict(item) for item in existing
    }
    added = 0
    enriched = 0
    for item in incoming:
        key = _build_compact_key(item)
        if key not in by_key:
            by_key[key] = dict(item)
            added += 1
        else:
            target = by_key[key]
            changed = False
            for opt_key in ("b", "a", "d", "ci", "s"):
                new_val = str(item.get(opt_key) or "").strip()
                if new_val and not str(target.get(opt_key) or "").strip():
                    target[opt_key] = new_val
                    changed = True
            if changed:
                enriched += 1
    return list(by_key.values()), added, enriched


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


def run_attractions(city_keys: List[str], sleep_sec: float = 0.8) -> Tuple[int, int, int]:
    existing: List[Dict[str, Any]] = load_json(ATTRACTIONS_PATH, [])
    incoming: List[Dict[str, Any]] = []
    for idx, ck in enumerate(city_keys):
        if idx > 0 and sleep_sec > 0:
            time.sleep(sleep_sec)
        fetched = fetch_osm_attractions_by_city(ck)
        print(f"  [景點] {ck}: {len(fetched)} 筆", flush=True)
        incoming.extend(fetched)
    merged, added, enriched = merge_compact_records(existing, incoming)
    ATTRACTIONS_PATH.parent.mkdir(parents=True, exist_ok=True)
    with ATTRACTIONS_PATH.open("w", encoding="utf-8") as f:
        json.dump(merged, f, ensure_ascii=False, separators=(",", ":"))
    print(f"離線文化景點 ETL 完成：新增 {added} 筆、補齊位置欄位 {enriched} 筆，總計 {len(merged)} 筆（儲存至 {ATTRACTIONS_PATH.name}）。", flush=True)
    return added, enriched, len(merged)


def run_pois(city_keys: List[str], sleep_sec: float = 0.8) -> Tuple[int, int, int]:
    existing: List[Dict[str, Any]] = load_json(POIS_PATH, [])
    incoming: List[Dict[str, Any]] = []
    for idx, ck in enumerate(city_keys):
        if idx > 0 and sleep_sec > 0:
            time.sleep(sleep_sec)
        fetched = fetch_osm_pois_by_city(ck)
        print(f"  [補給] {ck}: {len(fetched)} 筆", flush=True)
        incoming.extend(fetched)
    merged, added, enriched = merge_compact_records(existing, incoming)
    POIS_PATH.parent.mkdir(parents=True, exist_ok=True)
    with POIS_PATH.open("w", encoding="utf-8") as f:
        json.dump(merged, f, ensure_ascii=False, separators=(",", ":"))
    print(f"離線生活補給 POI ETL 完成：新增 {added} 筆、補齊位置欄位 {enriched} 筆，總計 {len(merged)} 筆（儲存至 {POIS_PATH.name}）。", flush=True)
    return added, enriched, len(merged)


def run_enrich() -> Tuple[int, int, int, int]:
    """針對全台現有 JSON 進行輕量條件式 Overpass 補齊（僅查詢具 branch / addr:street 標籤的資料）。"""
    poi_existing: List[Dict[str, Any]] = load_json(POIS_PATH, [])
    attr_existing: List[Dict[str, Any]] = load_json(ATTRACTIONS_PATH, [])

    tw_bbox = "21.8,119.2,26.4,122.1"
    poi_queries = [
        ("全台超商門市(branch)", f'[out:json][timeout:90];nwr["shop"="convenience"]["branch"]({tw_bbox});out center;'),
        ("全台超商地址(addr:street 北部)", f'[out:json][timeout:90];nwr["shop"="convenience"]["addr:street"](24.40,120.75,25.35,122.10);out center;'),
        ("全台超商地址(addr:street 中部)", f'[out:json][timeout:90];nwr["shop"="convenience"]["addr:street"](23.45,120.05,24.45,121.45);out center;'),
        ("全台超商地址(addr:street 南部與東離島)", f'[out:json][timeout:90];nwr["shop"="convenience"]["addr:street"](21.80,118.10,23.50,121.75);out center;'),
        ("全台加油站與醫院(branch/addr)", f'[out:json][timeout:90];(nwr["amenity"="fuel"]["branch"]({tw_bbox});nwr["amenity"="fuel"]["addr:street"]({tw_bbox});nwr["amenity"="hospital"]["addr:street"]({tw_bbox}););out center;'),
    ]

    poi_incoming: List[Dict[str, Any]] = []
    for label, q in poi_queries:
        data = query_overpass(q, "全台", label)
        if not data:
            continue
        batch: List[Dict[str, Any]] = []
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
            batch.append(_build_record(name, cat, float(lat), float(lng), tags))
        print(f"  [補齊 POI] {label}: {len(batch)} 筆", flush=True)
        poi_incoming.extend(batch)
        time.sleep(1.5)

    poi_merged, poi_added, poi_enriched = merge_compact_records(poi_existing, poi_incoming)
    with POIS_PATH.open("w", encoding="utf-8") as f:
        json.dump(poi_merged, f, ensure_ascii=False, separators=(",", ":"))
    print(f"POI 位置欄位補齊完成：新增 {poi_added} 筆、補齊 {poi_enriched} 筆，總計 {len(poi_merged)} 筆。", flush=True)

    attr_queries = [
        ("北部景點/廟宇/公園/市場(addr)", f'[out:json][timeout:90];(nwr["historic"]["name"]["addr:street"](24.40,120.75,25.35,122.10);nwr["tourism"~"{ALLOWED_TOURISM_REGEX}"]["name"]["addr:street"](24.40,120.75,25.35,122.10);nwr["amenity"~"^(place_of_worship|marketplace|arts_centre|theatre)$"]["name"]["addr:street"](24.40,120.75,25.35,122.10);nwr["leisure"="park"]["name"]["addr:street"](24.40,120.75,25.35,122.10););out center;'),
        ("中南部與東離島景點/廟宇/公園/市場(addr)", f'[out:json][timeout:90];(nwr["historic"]["name"]["addr:street"](21.80,118.10,24.45,121.80);nwr["tourism"~"{ALLOWED_TOURISM_REGEX}"]["name"]["addr:street"](21.80,118.10,24.45,121.80);nwr["amenity"~"^(place_of_worship|marketplace|arts_centre|theatre)$"]["name"]["addr:street"](21.80,118.10,24.45,121.80);nwr["leisure"="park"]["name"]["addr:street"](21.80,118.10,24.45,121.80););out center;'),
    ]

    attr_incoming: List[Dict[str, Any]] = []
    for label, q in attr_queries:
        data = query_overpass(q, "全台", label)
        if not data:
            continue
        batch = []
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
            batch.append(_build_record(name, cat, float(lat), float(lng), tags))
        print(f"  [補齊 景點] {label}: {len(batch)} 筆", flush=True)
        attr_incoming.extend(batch)
        time.sleep(1.5)

    attr_merged, attr_added, attr_enriched = merge_compact_records(attr_existing, attr_incoming)
    with ATTRACTIONS_PATH.open("w", encoding="utf-8") as f:
        json.dump(attr_merged, f, ensure_ascii=False, separators=(",", ":"))
    print(f"景點位置欄位補齊完成：新增 {attr_added} 筆、補齊 {attr_enriched} 筆，總計 {len(attr_merged)} 筆。", flush=True)
    return poi_added + attr_added, poi_enriched + attr_enriched, len(attr_merged), len(poi_merged)


def main() -> None:
    parser = argparse.ArgumentParser(description="GeoVoice 全台文化景點與生活補給 OSM ETL 工具")
    parser.add_argument(
        "--mode",
        choices=["osm-attractions", "osm-pois", "all", "enrich"],
        default="all",
    )
    parser.add_argument(
        "--city",
        default="all",
        help="縣市代碼（逗號分隔，或 all 代表全台 20 區）",
    )
    args = parser.parse_args()

    if args.mode == "enrich":
        added, enriched, attr_count, poi_count = run_enrich()
        if added + enriched > 0 or not DATA_VERSION_PATH.exists():
            update_data_manifest(attr_count, poi_count)
        return

    city_keys = (
        list(TAIWAN_CITY_BBOXES.keys())
        if args.city == "all"
        else [c.strip().lower() for c in args.city.split(",") if c.strip()]
    )

    total_changes = 0
    attr_count = len(load_json(ATTRACTIONS_PATH, []))
    poi_count = len(load_json(POIS_PATH, []))

    if args.mode in ("osm-attractions", "all"):
        added_attr, enriched_attr, attr_count = run_attractions(city_keys)
        total_changes += added_attr + enriched_attr
    if args.mode in ("osm-pois", "all"):
        added_poi, enriched_poi, poi_count = run_pois(city_keys)
        total_changes += added_poi + enriched_poi

    if total_changes > 0 or not DATA_VERSION_PATH.exists():
        update_data_manifest(attr_count, poi_count)


if __name__ == "__main__":
    main()
