import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import etl_osm_data  # noqa: E402


class TestTaiwanCoverage(unittest.TestCase):
    def test_covers_main_island_and_offshore_regions(self):
        expected = {
            "taipei", "newtaipei", "keelung", "taoyuan", "hsinchu", "miaoli",
            "taichung", "changhua", "nantou", "yunlin", "chiayi", "tainan",
            "kaohsiung", "pingtung", "yilan", "hualien", "taitung",
            "penghu", "kinmen", "lienchiang",
        }
        self.assertTrue(expected.issubset(set(etl_osm_data.TAIWAN_CITY_BBOXES.keys())))


class TestClassifyAttractionTags(unittest.TestCase):
    def test_classifies_culture_park_and_market(self):
        self.assertEqual(
            etl_osm_data.classify_attraction_tags({"name": "赤崁樓", "historic": "monument"}),
            ("culture", "赤崁樓"),
        )
        self.assertEqual(
            etl_osm_data.classify_attraction_tags({"name": "奇美博物館", "tourism": "museum"}),
            ("culture", "奇美博物館"),
        )
        self.assertEqual(
            etl_osm_data.classify_attraction_tags({"name": "大天后宮", "amenity": "place_of_worship"}),
            ("culture", "大天后宮"),
        )
        self.assertEqual(
            etl_osm_data.classify_attraction_tags({"name": "大安森林公園", "leisure": "park"}),
            ("park", "大安森林公園"),
        )
        self.assertEqual(
            etl_osm_data.classify_attraction_tags({"name": "永樂市場", "amenity": "marketplace"}),
            ("market", "永樂市場"),
        )

    def test_ignores_unnamed_or_unrelated(self):
        self.assertEqual(
            etl_osm_data.classify_attraction_tags({"historic": "monument"}),
            (None, ""),
        )
        self.assertEqual(
            etl_osm_data.classify_attraction_tags({"name": "普通住宅", "building": "apartments"}),
            (None, ""),
        )
        self.assertEqual(
            etl_osm_data.classify_attraction_tags({"name": "某飯店", "tourism": "hotel"}),
            (None, ""),
        )
        self.assertEqual(
            etl_osm_data.classify_attraction_tags({"name": "某民宿", "tourism": "guest_house"}),
            (None, ""),
        )


class TestClassifyPoiTags(unittest.TestCase):
    def test_classifies_convenience_fuel_hospital_and_transit(self):
        self.assertEqual(
            etl_osm_data.classify_poi_tags({"shop": "convenience", "brand": "7-ELEVEN"}),
            ("convenience", "7-ELEVEN"),
        )
        self.assertEqual(
            etl_osm_data.classify_poi_tags({"shop": "convenience"}),
            ("convenience", "便利商店"),
        )
        self.assertEqual(
            etl_osm_data.classify_poi_tags({"amenity": "fuel"}),
            ("fuel", "加油站"),
        )
        self.assertEqual(
            etl_osm_data.classify_poi_tags({"amenity": "hospital", "name": "成大醫院"}),
            ("hospital", "成大醫院"),
        )
        self.assertEqual(
            etl_osm_data.classify_poi_tags({"railway": "station", "name": "台南車站"}),
            ("transit", "台南車站"),
        )
        self.assertEqual(
            etl_osm_data.classify_poi_tags({"railway": "station"}),
            (None, ""),
        )
        self.assertEqual(
            etl_osm_data.classify_poi_tags({"railway": "subway_entrance", "name": "1號出入口"}),
            (None, ""),
        )
        self.assertEqual(
            etl_osm_data.classify_poi_tags({"amenity": "fuel", "name": "CPC"}),
            ("fuel", "台灣中油"),
        )
        self.assertEqual(
            etl_osm_data.classify_poi_tags({"shop": "convenience", "name": "OK"}),
            ("convenience", "OK超商"),
        )
        self.assertEqual(
            etl_osm_data.classify_poi_tags({"shop": "convenience", "name": "全家"}),
            ("convenience", "全家便利商店"),
        )


class TestMergeCompactRecords(unittest.TestCase):
    def test_deduplicates_and_enriches_optional_location_fields(self):
        existing = [{"n": "赤崁樓", "c": "culture", "lat": 22.99741, "lng": 120.20254}]
        incoming = [
            {"n": "赤崁樓", "c": "culture", "lat": 22.99742, "lng": 120.20253, "a": "民族路二段212號", "d": "中西區"},
            {"n": "祀典武廟", "c": "culture", "lat": 22.99640, "lng": 120.20200},
        ]
        merged, added, enriched = etl_osm_data.merge_compact_records(existing, incoming)
        self.assertEqual(added, 1)
        self.assertEqual(enriched, 1)
        self.assertEqual(len(merged), 2)
        self.assertEqual(merged[0]["a"], "民族路二段212號")
        self.assertEqual(merged[0]["d"], "中西區")

    def test_extracts_branch_address_district_city(self):
        extras = etl_osm_data.extract_location_extras(
            {
                "branch": "民族門市",
                "addr:street": "民族路二段",
                "addr:housenumber": "212號",
                "addr:district": "中西區",
                "addr:city": "台南市",
            },
            "7-Eleven",
        )
        self.assertEqual(
            extras,
            {"b": "民族門市", "a": "民族路二段212號", "d": "中西區", "ci": "臺南市"},
        )
        # Rejects non-22-county addr:city & builds concise summary
        bad_city = etl_osm_data.extract_location_extras(
            {"addr:city": "Hualien City", "historic": "monument", "deity": "媽祖"},
            "天后宮",
        )
        self.assertNotIn("ci", bad_city)
        self.assertIn("主祀 媽祖", bad_city["s"])
        hosp = etl_osm_data.extract_location_extras(
            {"amenity": "hospital", "emergency": "yes", "addr:city": "吉安鄉"},
            "醫院",
        )
        self.assertNotIn("ci", hosp)
        self.assertEqual(hosp["s"], "附設急診服務")


class TestDataVersionBump(unittest.TestCase):
    def test_bumps_version_same_day_or_new_day(self):
        next_same = etl_osm_data.bump_data_version("2026.12.16")
        self.assertTrue(len(next_same.split(".")) >= 3)
        next_suffix = etl_osm_data.bump_data_version(next_same)
        self.assertNotEqual(next_same, next_suffix)
        # Non-digit tail must not raise ValueError
        import datetime
        today = datetime.datetime.now(datetime.timezone.utc).strftime("%Y.%m.%d")
        self.assertEqual(etl_osm_data.bump_data_version(f"{today}.foo"), f"{today}.1")


class TestBuildOfflineDb(unittest.TestCase):
    def test_resolve_nearest_township_and_normalize(self):
        import build_offline_db

        townships = [
            {"city": "臺南市", "district": "中西區", "lat": 22.992, "lng": 120.202},
            {"city": "臺北市", "district": "信義區", "lat": 25.033, "lng": 121.5654},
        ]
        city, dist = build_offline_db.resolve_nearest_township(22.9974, 120.2025, townships)
        self.assertEqual((city, dist), ("臺南市", "中西區"))
        self.assertEqual(
            build_offline_db.build_place_key("convenience", 22.99741, 120.20254, "7-ELEVEN"),
            "convenience|22.9974|120.2025|7-ELEVEN",
        )
        # Half-up parity at .xxxx5 matches TypeScript roundHalfUp()
        self.assertEqual(
            build_offline_db.build_place_key("culture", 22.99745, 120.20255, "測試點"),
            "culture|22.9975|120.2026|測試點",
        )
        self.assertEqual(build_offline_db.format_address_display("西門路四段15"), "西門路四段15號")
        self.assertEqual(build_offline_db.format_address_display("民族路二段212號"), "民族路二段212號")

    def test_spatial_deduplication_merges_node_way_and_culture_park(self):
        import build_offline_db

        rows = [
            ("k1", "洲仔尾保寧宮", "", "culture", "臺南市", "永康區", "", "", 23.04015, 120.22842, "osm", "t"),
            ("k2", "洲仔尾保寧宮", "", "culture", "臺南市", "永康區", "保寧路1號", "歷史廟宇", 23.04012, 120.22839, "osm", "t"),
            ("k3", "延平郡王祠", "", "park", "臺南市", "中西區", "", "", 22.9880, 120.2070, "osm", "t"),
            ("k4", "延平郡王祠", "", "culture", "臺南市", "中西區", "開山路152號", "", 22.9883, 120.2070, "osm", "t"),
            ("k5", "善導寺", "", "culture", "臺北市", "中正區", "", "", 25.0445, 121.5229, "osm", "t"),
            ("k6", "善導寺", "", "transit", "臺北市", "中正區", "", "", 25.0448, 121.5232, "osm", "t"),
        ]
        deduped, merged = build_offline_db.deduplicate_rows_spatial(rows)
        self.assertEqual(merged, 2)
        self.assertEqual(len(deduped), 4)
        shandao = [r for r in deduped if r[1] == "善導寺"]
        self.assertEqual(len(shandao), 2)


class TestEnrichCvsStores(unittest.TestCase):
    def test_rejects_corporate_sequence_branch_and_normalizes_brand_prefixes(self):
        import enrich_cvs_stores as ec

        self.assertTrue(ec.is_corporate_seq_branch("屏東縣第二二六分公司"))
        self.assertTrue(ec.is_corporate_seq_branch("第五二七八分公司"))
        self.assertEqual(ec.normalize_branch_name("7-eleven", "屏東縣第二二六分公司"), "")
        self.assertEqual(ec.normalize_branch_name("7-eleven", "千翔"), "千翔門市")
        self.assertEqual(ec.normalize_branch_name("familymart", "全家芳苑王功店"), "芳苑王功店")
        self.assertEqual(ec.normalize_branch_name("okmart", "桃園文中東分公司"), "桃園文中東店")

    def test_extracts_address_keys_with_chinese_numerals_and_multidoor(self):
        import enrich_cvs_stores as ec

        city, dist, keys = ec.extract_address_keys("台北市中正區忠孝東路二段311、313號1樓")
        self.assertEqual((city, dist), ("臺北市", "中正區"))
        self.assertIn("忠孝東路2段311", keys)
        self.assertIn("忠孝東路2段313", keys)

    def test_arbitrates_conflicts_and_fills_missing_branch_and_address(self):
        import enrich_cvs_stores as ec

        townships = [{"city": "臺北市", "district": "中正區", "lat": 25.0324, "lng": 121.5183}]
        pois = [
            {"n": "7-Eleven", "c": "convenience", "lat": 25.04, "lng": 121.52, "a": "許昌街17", "ci": "臺北市", "d": "中正區"},
            {"n": "7-Eleven", "c": "convenience", "lat": 25.041, "lng": 121.521, "b": "既有門市", "a": "館前路1", "ci": "臺北市", "d": "中正區"},
            {"n": "全家便利商店", "c": "convenience", "lat": 25.042, "lng": 121.522, "b": "全家測試店", "ci": "臺北市", "d": "中正區"},
        ]
        cojad = [
            {"brand": "7-eleven", "branch": "千翔門市", "core": "千翔", "city": "臺北市", "district": "中正區", "address": "許昌街17號", "addr_keys": ["許昌街17"]},
            {"brand": "7-eleven", "branch": "新名門市", "core": "新名", "city": "臺北市", "district": "中正區", "address": "館前路1號", "addr_keys": ["館前路1"]},
            {"brand": "familymart", "branch": "測試店", "core": "測試", "city": "臺北市", "district": "中正區", "address": "公園路10號", "addr_keys": ["公園路10"]},
        ]
        updated, stats = ec.enrich_pois_with_external_sources(pois, townships, cojad, [])
        self.assertEqual(updated[0]["b"], "千翔門市")
        self.assertEqual(updated[1]["b"], "既有門市")  # keeps OSM on conflict
        self.assertEqual(stats["branch_conflict_kept_osm"], 1)
        self.assertEqual(updated[2]["b"], "測試店")
        self.assertEqual(updated[2]["a"], "公園路10號")


if __name__ == "__main__":
    unittest.main()
