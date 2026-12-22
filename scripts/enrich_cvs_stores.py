#!/usr/bin/env python3
"""GeoVoice 超商門市名稱（branch）與地址多源離線補齊與衝突仲裁腳本。

整合三種資料來源，並強制進行品牌／名稱正規化、唯一性比對與衝突報告：
- 來源 A：OSM 既有座標與延伸標籤（operator:branch / official_name / alt_name / addr:housename）
- 來源 B：政府資料開放平臺 data.gov.tw「全國5大超商資料集」（OGDL 官方授權）
  * 衝突防護：自動剔除「第XX分公司」等公司登記流水號，僅採納具可讀性之門市名稱（如 OK／富達零售），
    並以正規化門牌／店名輔助補齊地址。
- 來源 C：社群維護開源門市清單（Cojad/taiwan-7Eleven-store，每日更新）
  * 授權備註：該儲存庫未附開源授權檔（license: NONE），僅供離線研究測試或使用者自行確認條款後執行。
  * 放棄來源：ctiml/convenience-store-data（最後更新 2015-09-09，已過時 11 年，拒絕混入）。

安全原則：
- 僅針對「唯一精準命中」之紀錄進行非破壞性回填（絕不覆蓋既有 OSM 門市名）。
- 所有多重命中或與既有 OSM 門市名衝突者，一律保留既有 OSM 資料並輸出統計報告。
"""

from __future__ import annotations

import collections
import csv
import io
import json
import re
import ssl
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import etl_osm_data

ROOT_DIR = Path(__file__).resolve().parent.parent
POIS_PATH = ROOT_DIR / "assets" / "data" / "pois.json"
TOWNSHIPS_PATH = ROOT_DIR / "assets" / "data" / "tw_townships.json"

GOV_CVS_CSV_URL = "https://data.gcis.nat.gov.tw/od/file?oid=C054F05C-0A6B-428C-B388-288BDB0618E4"
COJAD_BASE = "https://raw.githubusercontent.com/Cojad/taiwan-7Eleven-store/master"

COJAD_SOURCES: List[Tuple[str, str]] = [
    ("7-eleven", "stores-711.json"),
    ("familymart", "stores-familymart.json"),
    ("hilife", "stores-hilife.json"),
    ("okmart", "stores-okmart.json"),
]

GOV_COMPANY_TO_BRAND: Dict[str, str] = {
    "統一超商股份有限公司": "7-eleven",
    "全家便利商店股份有限公司": "familymart",
    "萊爾富國際股份有限公司": "hilife",
    "富達零售股份有限公司": "okmart",
}

CORPORATE_SEQ_BRANCH_RE = re.compile(r"第[一二三四五六七八九十百千○零〇\d]+分公司")
FULLWIDTH_TRANS = str.maketrans("０１２３４５６７８９－（）　", "0123456789-() ")
CHINESE_NUM_MAP = {
    "一": "1",
    "二": "2",
    "三": "3",
    "四": "4",
    "五": "5",
    "六": "6",
    "七": "7",
    "八": "8",
    "九": "9",
    "十": "10",
}


def create_ssl_context() -> ssl.SSLContext:
    ctx = ssl.create_default_context()
    verify_strict = getattr(ssl, "VERIFY_X509_STRICT", 0)
    if verify_strict:
        ctx.verify_flags &= ~verify_strict
    return ctx


SSL_CONTEXT = create_ssl_context()


def canonical_brand(name: str) -> Optional[str]:
    low = name.strip().lower()
    if not low:
        return None
    if "7-eleven" in low or "7-11" in low or "統一超商" in low or "seven" in low:
        return "7-eleven"
    if "全家" in low or "familymart" in low:
        return "familymart"
    if "萊爾富" in low or "hi-life" in low or "hilife" in low:
        return "hilife"
    if low == "ok" or "ok超商" in low or "ok便利商店" in low or "okmart" in low:
        return "okmart"
    return None


def is_corporate_seq_branch(raw_branch: str) -> bool:
    return bool(CORPORATE_SEQ_BRANCH_RE.search(raw_branch.strip()))


def normalize_branch_name(brand: str, raw_branch: str) -> str:
    b = raw_branch.translate(FULLWIDTH_TRANS).strip()
    if not b or is_corporate_seq_branch(b):
        return ""
    if brand == "7-eleven":
        b = re.sub(r"^(?:7-Eleven|7-11|統一超商)\s*", "", b, flags=re.IGNORECASE).strip()
        if b.endswith("分公司"):
            b = b[:-3] + "門市"
        elif not b.endswith(("門市", "店", "站", "館", "廣場", "中心")):
            b = f"{b}門市"
    elif brand == "familymart":
        b = re.sub(r"^全家(?:便利商店)?\s*", "", b).strip()
        if b.endswith("分公司"):
            b = b[:-3] + "店"
    elif brand == "hilife":
        b = re.sub(r"^(?:萊爾富|Hi-Life)\s*", "", b, flags=re.IGNORECASE).strip()
        if b.endswith("分公司"):
            b = b[:-3] + "店"
    elif brand == "okmart":
        b = re.sub(r"^(?:OK超商|OK便利商店|OKmart|OK)\s*", "", b, flags=re.IGNORECASE).strip()
        if b.endswith("分公司"):
            b = b[:-3] + "店"
    return b.strip()


def core_branch_token(branch: str) -> str:
    s = branch.translate(FULLWIDTH_TRANS).strip().lower()
    s = re.sub(r"^(?:全家|萊爾富|7-eleven|統一超商|ok超商|ok便利商店|ok)\s*", "", s)
    s = re.sub(r"(?:門市|分公司|店)$", "", s)
    return s.strip()


def _normalize_chinese_seg(text: str) -> str:
    def repl(m: re.Match[str]) -> str:
        ch = m.group(1)
        return f"{CHINESE_NUM_MAP.get(ch, ch)}段"

    return re.sub(r"([一二三四五六七八九十])段", repl, text)


def extract_address_keys(raw_addr: str) -> Tuple[str, str, List[str]]:
    """將台灣地址正規化為 (city, district, [road_and_number_keys])，支援多門牌拆分。"""
    s = raw_addr.translate(FULLWIDTH_TRANS).replace("台", "臺").strip()
    if not s:
        return "", "", []
    # 移除郵遞區號前綴
    s = re.sub(r"^\d{3,6}\s*", "", s)

    city = ""
    dist = ""
    m = re.match(r"^([^市縣]{2}[市縣])([^區鄉鎮市]{1,4}[區鄉鎮市])(.*)$", s)
    rest = s
    if m:
        city, dist, rest = m.group(1), m.group(2), m.group(3)

    # 去除村/里/鄰
    rest = re.sub(r"^[^路街道]{1,4}[村里]", "", rest)
    rest = re.sub(r"\d+鄰", "", rest)
    # 去除樓層/地下室/括號備註
    rest = re.sub(r"\(.*?\)", "", rest)
    rest = re.sub(r"(?:地下)?[一二三四五六七八九十\d]+樓.*$", "", rest)
    rest = re.sub(r"[bB]?\d+[fF].*$", "", rest)
    rest = rest.replace(" ", "").strip()
    rest = _normalize_chinese_seg(rest)

    # 擷取主路名（含段/巷/弄）與所有主門牌號
    road_match = re.match(r"^([^\d、，,]+?(?:路|街|大道|道)(?:\d+段)?(?:\d+巷)?(?:\d+弄)?)(.*)$", rest)
    if not road_match:
        return city, dist, []
    road = road_match.group(1)
    num_part = road_match.group(2)
    keys: List[str] = []
    # 支援 311、313號 / 98之1號 / 15-2號 / 15
    for part in re.split(r"[、，,]", num_part):
        nm = re.search(r"(\d+)(?:[之\-](\d+))?", part)
        if nm:
            base = nm.group(1)
            sub = nm.group(2)
            keys.append(f"{road}{base}-{sub}" if sub else f"{road}{base}")
            if sub and f"{road}{base}" not in keys:
                keys.append(f"{road}{base}")
    return city, dist, list(dict.fromkeys(keys))


def resolve_nearest_city_district(lat: float, lng: float, townships: List[Dict[str, Any]]) -> Tuple[str, str]:
    import math

    best_c = ""
    best_d = ""
    best_s = float("inf")
    cos_lat = math.cos(math.radians(lat))
    for t in townships:
        dl = lat - float(t["lat"])
        dg = (lng - float(t["lng"])) * cos_lat
        sc = dl * dl + dg * dg
        if sc < best_s:
            best_s = sc
            best_c = str(t["city"])
            best_d = str(t["district"])
    return best_c, best_d


def load_gov_cvs_records() -> List[Dict[str, str]]:
    req = urllib.request.Request(GOV_CVS_CSV_URL, headers={"User-Agent": "GeoVoice-ETL/3.3"})
    with urllib.request.urlopen(req, timeout=30, context=SSL_CONTEXT) as resp:
        text = resp.read().decode("utf-8-sig", errors="replace")
    reader = csv.DictReader(io.StringIO(text))
    records: List[Dict[str, str]] = []
    for row in reader:
        brand = GOV_COMPANY_TO_BRAND.get(str(row.get("公司名稱") or "").strip())
        if not brand:
            continue
        status = str(row.get("分公司狀態") or "").strip()
        if "核准設立" not in status and status != "01":
            continue
        raw_name = str(row.get("分公司名稱") or "").strip()
        raw_addr = str(row.get("分公司地址") or "").strip()
        norm_branch = normalize_branch_name(brand, raw_name)
        city, dist, addr_keys = extract_address_keys(raw_addr)
        if not city or not dist or not addr_keys:
            continue
        records.append({
            "source": "data.gov.tw",
            "brand": brand,
            "raw_branch": raw_name,
            "branch": norm_branch,
            "city": city,
            "district": dist,
            "address": raw_addr.translate(FULLWIDTH_TRANS).replace("台", "臺"),
            "addr_keys": addr_keys,  # type: ignore[dict-item]
        })
    return records


def load_cojad_records() -> List[Dict[str, Any]]:
    records: List[Dict[str, Any]] = []
    for brand, filename in COJAD_SOURCES:
        url = f"{COJAD_BASE}/{filename}"
        req = urllib.request.Request(url, headers={"User-Agent": "GeoVoice-ETL/3.3"})
        with urllib.request.urlopen(req, timeout=30, context=SSL_CONTEXT) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        for _sid, item in data.items():
            raw_store = str(item.get("store") or "").strip()
            raw_addr = str(item.get("address") or "").strip()
            norm_branch = normalize_branch_name(brand, raw_store)
            city, dist, addr_keys = extract_address_keys(raw_addr)
            if not city or not dist or not norm_branch:
                continue
            # 精簡地址（保留路名門牌，移除前綴縣市區與樓層）
            short_addr = re.sub(r"^[^市縣]{2}[市縣][^區鄉鎮市]{1,4}[區鄉鎮市]", "", raw_addr.translate(FULLWIDTH_TRANS).replace("台", "臺"))
            short_addr = re.sub(r"^[^路街道]{1,4}[村里]", "", short_addr)
            short_addr = re.sub(r"\d+鄰", "", short_addr)
            short_addr = re.sub(r"(?:地下)?[一二三四五六七八九十\d]+樓.*$", "", short_addr).strip()
            records.append({
                "source": "cojad",
                "brand": brand,
                "branch": norm_branch,
                "core": core_branch_token(norm_branch),
                "city": city,
                "district": dist,
                "address": short_addr[:80],
                "addr_keys": addr_keys,
            })
    return records


def enrich_pois_with_external_sources(
    pois: List[Dict[str, Any]],
    townships: List[Dict[str, Any]],
    cojad_rows: List[Dict[str, Any]],
    gov_rows: List[Dict[str, Any]],
) -> Tuple[List[Dict[str, Any]], Dict[str, int]]:
    stats: Dict[str, int] = collections.Counter()

    # 建立 Cojad 索引：(brand, city, dist, addr_key) -> list & (brand, city, dist, core) -> list
    cojad_by_addr: Dict[Tuple[str, str, str, str], List[Dict[str, Any]]] = collections.defaultdict(list)
    cojad_by_core: Dict[Tuple[str, str, str, str], List[Dict[str, Any]]] = collections.defaultdict(list)
    for r in cojad_rows:
        for ak in r["addr_keys"]:
            cojad_by_addr[(r["brand"], r["city"], r["district"], ak)].append(r)
        if r["core"]:
            cojad_by_core[(r["brand"], r["city"], r["district"], r["core"])].append(r)

    # 建立 data.gov.tw 索引（僅針對有可讀門市名的項目，如 OK／富達零售）
    gov_by_addr: Dict[Tuple[str, str, str, str], List[Dict[str, Any]]] = collections.defaultdict(list)
    for r in gov_rows:
        if r["branch"]:
            for ak in r["addr_keys"]:
                gov_by_addr[(r["brand"], r["city"], r["district"], ak)].append(r)
        else:
            stats["gov_skipped_seq_branch"] += 1

    updated: List[Dict[str, Any]] = []
    for raw_item in pois:
        item = dict(raw_item)
        if item.get("c") != "convenience":
            updated.append(item)
            continue

        brand = canonical_brand(str(item.get("n") or ""))
        if not brand:
            updated.append(item)
            continue

        fb_city, fb_dist = resolve_nearest_city_district(float(item["lat"]), float(item["lng"]), townships)
        city = str(item.get("ci") or "").replace("台", "臺").strip() or fb_city
        dist = str(item.get("d") or "").strip() or fb_dist
        cur_branch = str(item.get("b") or "").strip()
        cur_addr = str(item.get("a") or "").strip()

        # 若既有 branch 帶有重複品牌前綴，先進行正規化優化
        if cur_branch:
            norm_existing = normalize_branch_name(brand, cur_branch)
            if norm_existing and norm_existing != cur_branch:
                item["b"] = norm_existing
                cur_branch = norm_existing
                stats["normalized_existing_branch"] += 1

        # 擷取既有地址索引鍵（若無地址則無法用地址配對）
        addr_keys: List[str] = []
        if cur_addr:
            _, _, addr_keys = extract_address_keys(f"{city}{dist}{cur_addr}")

        # 1. 地址 -> 補門市名（優先來源 C Cojad，其次來源 B data.gov.tw 可讀名稱）
        if addr_keys:
            matched_c: List[Dict[str, Any]] = []
            seen_cores = set()
            for ak in addr_keys:
                for cand in cojad_by_addr.get((brand, city, dist, ak), []):
                    if cand["core"] not in seen_cores:
                        seen_cores.add(cand["core"])
                        matched_c.append(cand)
            if len(matched_c) == 1:
                cand = matched_c[0]
                if not cur_branch:
                    item["b"] = cand["branch"]
                    cur_branch = cand["branch"]
                    stats["branch_from_cojad_addr"] += 1
                else:
                    if core_branch_token(cur_branch) != cand["core"]:
                        stats["branch_conflict_kept_osm"] += 1
            elif len(matched_c) > 1:
                stats["addr_ambiguous_skipped"] += 1

            # 來源 B（OK／富達零售可讀門市名）
            if not cur_branch:
                matched_g: List[Dict[str, Any]] = []
                seen_gb = set()
                for ak in addr_keys:
                    for cand in gov_by_addr.get((brand, city, dist, ak), []):
                        if cand["branch"] not in seen_gb:
                            seen_gb.add(cand["branch"])
                            matched_g.append(cand)
                if len(matched_g) == 1:
                    item["b"] = matched_g[0]["branch"]
                    cur_branch = matched_g[0]["branch"]
                    stats["branch_from_gov_addr"] += 1

        # 2. 既有門市名 -> 反向補齊缺漏的地址（限同品牌＋同縣市區唯一命中）
        if cur_branch and not cur_addr:
            core = core_branch_token(cur_branch)
            cands = cojad_by_core.get((brand, city, dist, core), [])
            if len(cands) == 1 and cands[0]["address"]:
                item["a"] = cands[0]["address"]
                item["ci"] = item.get("ci") or cands[0]["city"]
                item["d"] = item.get("d") or cands[0]["district"]
                stats["addr_from_cojad_branch"] += 1
            elif len(cands) > 1:
                stats["branch_ambiguous_addr_skipped"] += 1

        updated.append(item)

    return updated, dict(stats)


def main() -> None:
    pois = etl_osm_data.load_json(POIS_PATH, [])
    townships = etl_osm_data.load_json(TOWNSHIPS_PATH, [])

    print("載入來源 B：data.gov.tw 全國5大超商資料集...", flush=True)
    gov_rows = load_gov_cvs_records()
    print(f"  data.gov.tw 核准設立有效筆數：{len(gov_rows)}", flush=True)

    print("載入來源 C：Cojad/taiwan-7Eleven-store（每日更新）...", flush=True)
    cojad_rows = load_cojad_records()
    print(f"  Cojad 門市有效筆數：{len(cojad_rows)}", flush=True)

    updated, stats = enrich_pois_with_external_sources(pois, townships, cojad_rows, gov_rows)
    changed = sum(
        stats.get(k, 0)
        for k in (
            "normalized_existing_branch",
            "branch_from_cojad_addr",
            "branch_from_gov_addr",
            "addr_from_cojad_branch",
        )
    )
    print("多源仲裁與衝突統計：", json.dumps(stats, ensure_ascii=False, indent=2), flush=True)

    if changed > 0:
        with POIS_PATH.open("w", encoding="utf-8") as f:
            json.dump(updated, f, ensure_ascii=False, separators=(",", ":"))
        attr_count = len(etl_osm_data.load_json(etl_osm_data.ATTRACTIONS_PATH, []))
        etl_osm_data.update_data_manifest(attr_count, len(updated))


if __name__ == "__main__":
    main()
