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


if __name__ == "__main__":
    unittest.main()
