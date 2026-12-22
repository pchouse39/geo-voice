import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => false },
  CapacitorHttp: { get: vi.fn(), post: vi.fn() },
  registerPlugin: vi.fn(() => ({})),
}));

vi.mock("@capacitor/local-notifications", () => ({
  LocalNotifications: {
    checkPermissions: vi.fn(async () => ({ display: "granted" })),
    requestPermissions: vi.fn(async () => ({ display: "granted" })),
    schedule: vi.fn(async () => undefined),
  },
}));

vi.mock("@capacitor/network", () => ({
  Network: {
    getStatus: vi.fn(async () => ({ connected: true, connectionType: "wifi" })),
  },
}));

vi.mock("@capacitor-community/sqlite", () => ({
  CapacitorSQLite: {},
  SQLiteConnection: vi.fn(),
}));

import {
  bboxMarginDeg,
  buildPlaceKey,
  haversineDistanceM,
  isValidCoord,
  normalizeCategory,
  normalizeTaiwanCity,
  resolveOfflineTownship,
} from "../src/geo.js";
import { buildOfflineGuide, isTaiwanHolidayOrWeekend } from "../src/guide_engine.js";
import { exportBookmarksJson, importBookmarksJson } from "../src/native/backup.js";
import {
  escapeLike,
  findNearbyPlaces,
  getDatabaseStats,
  getThemeMode,
  MemoryGeoDb,
  openOfflineDatabase,
  restoreBookmark,
  searchPlacesOffline,
  setSetting,
  toggleBookmark,
  upsertPlacesTransaction,
} from "../src/native/db.js";
import {
  compareVersions,
  syncLocalAreaOverpass,
  syncStaticDatabase,
} from "../src/native/updater.js";
import {
  buildPlaceDisplayText,
  computeBearingDeg,
  countPlaceNames,
  deduplicatePlaces,
  extractRoadHint,
  formatAddressDisplay,
  formatCardinalDirection,
  formatDistanceWithBearing,
  isDuplicateInList,
  normalizeBranchDisplay,
  resolveReferenceLandmark,
} from "../src/place_display.js";
import { nextThemeMode, normalizeThemeMode, themeModeLabel } from "../src/theme.js";

function seedMemoryDb(): MemoryGeoDb {
  const db = new MemoryGeoDb();
  db.townships = [
    { city: "臺南市", district: "中西區", lat: 22.992, lng: 120.202 },
    { city: "臺北市", district: "信義區", lat: 25.033, lng: 121.5654 },
  ];
  db.places = [
    {
      place_key: "culture|22.9974|120.2025|赤崁樓",
      name: "赤崁樓",
      category: "culture",
      city: "臺南市",
      district: "中西區",
      address: "民族路二段",
      summary: "國定古蹟",
      lat: 22.9974,
      lng: 120.2025,
      source: "bundled",
      updated_at: "2026-12-16T00:00:00Z",
    },
    {
      place_key: "culture|22.9964|120.2020|祀典武廟",
      name: "祀典武廟",
      category: "culture",
      city: "臺南市",
      district: "中西區",
      address: "永福路二段",
      summary: "",
      lat: 22.9964,
      lng: 120.202,
      source: "bundled",
      updated_at: "2026-12-16T00:00:00Z",
    },
    {
      place_key: "convenience|22.9970|120.2030|7-ELEVEN 民族門市",
      name: "7-ELEVEN 民族門市",
      category: "convenience",
      city: "臺南市",
      district: "中西區",
      address: "",
      summary: "",
      lat: 22.997,
      lng: 120.203,
      source: "bundled",
      updated_at: "2026-12-16T00:00:00Z",
    },
    {
      place_key: "culture|25.0339|121.5645|台北101觀景台",
      name: "台北101觀景台",
      category: "culture",
      city: "臺北市",
      district: "信義區",
      address: "",
      summary: "",
      lat: 25.0339,
      lng: 121.5645,
      source: "bundled",
      updated_at: "2026-12-16T00:00:00Z",
    },
  ];
  return db;
}

describe("GeoVoice Capacitor offline engine", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = vi.fn() as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.clearAllMocks();
  });

  it("resolves nearest Taiwan township offline and measures Haversine distance", () => {
    const db = seedMemoryDb();
    const resolved = resolveOfflineTownship(22.997, 120.202, db.townships);
    expect(resolved?.city).toBe("臺南市");
    expect(resolved?.district).toBe("中西區");
    expect(haversineDistanceM(22.9974, 120.2025, 22.9964, 120.202)).toBeLessThan(150);
  });

  it("queries nearby places within radius and sorts offline keyword search by GPS distance", async () => {
    const db = seedMemoryDb();
    const nearby = await findNearbyPlaces(db, 22.997, 120.2025, 800);
    expect(nearby.map((p) => p.name)).toContain("赤崁樓");
    expect(nearby.map((p) => p.name)).not.toContain("台北101觀景台");

    // Search all culture places sorted from Tainan GPS -> 赤崁樓 & 祀典武廟 come before 台北101
    const search = await searchPlacesOffline(db, {
      category: "culture",
      lat: 22.997,
      lng: 120.2025,
      limit: 10,
    });
    expect(search[0].city).toBe("臺南市");
    expect(search[search.length - 1].city).toBe("臺北市");
    expect(search[0].distanceM!).toBeLessThan(search[search.length - 1].distanceM!);
  });

  it("builds deterministic 4-bullet guide without Gemini API Key", async () => {
    const db = seedMemoryDb();
    const nearby = await findNearbyPlaces(db, 22.997, 120.2025, 800);
    const township = resolveOfflineTownship(22.997, 120.2025, db.townships);

    expect(isTaiwanHolidayOrWeekend(new Date("2026-10-10T10:00:00"))).toBe(true);
    expect(isTaiwanHolidayOrWeekend(new Date("2026-10-12T10:00:00"))).toBe(false);

    const guide = buildOfflineGuide({
      township,
      places: nearby,
      radiusM: 800,
      date: new Date("2026-10-10T14:00:00"),
    });

    expect(guide.areaLabel).toContain("臺南市 中西區");
    expect(guide.districtVibe).toBe("文史古蹟區");
    expect(guide.bullets).toHaveLength(4);
    expect(guide.bullets[0]).toContain("赤崁樓");
    expect(guide.ttsScript).toContain("赤崁樓");
  });

  it("preserves user bookmarks and notes across database updates and backup export/import", async () => {
    const db = seedMemoryDb();
    const chihkan = db.places[0];
    const saved = await toggleBookmark(db, chihkan);
    expect(saved).toBe(true);

    // Update places via Track 1 transaction -> bookmarks must remain intact
    await upsertPlacesTransaction(db, [
      {
        place_key: "park|22.998|120.201|吳園藝文中心",
        name: "吳園藝文中心",
        category: "park",
        city: "臺南市",
        district: "中西區",
        address: "",
        summary: "",
        lat: 22.998,
        lng: 120.201,
        source: "static_cdn",
        updated_at: "2026-12-17T00:00:00Z",
      },
    ]);

    const exported = await exportBookmarksJson(db);
    expect(exported.count).toBe(1);

    const freshDb = seedMemoryDb();
    const importedCount = await importBookmarksJson(
      freshDb,
      JSON.stringify({ app: "GeoVoice", exportedAt: "2026-12-17", bookmarks: db.bookmarks })
    );
    expect(importedCount).toBe(1);
    expect(freshDb.bookmarks[0].place_name).toBe("赤崁樓");
  });

  it("supports Track 1 static CDN sync and Track 2 local 3km Overpass sync", async () => {
    const db = seedMemoryDb();
    await setSetting(db, "data_version", "2026.12.16");

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/data_version.json")) {
        return new Response(
          JSON.stringify({
            version: "2027.01.15",
            updatedAt: "2027-01-15T03:00:00Z",
            attractionsCount: 1,
            poisCount: 1,
          }),
          { status: 200 }
        );
      }
      if (url.endsWith("/attractions.json")) {
        return new Response(
          JSON.stringify([{ n: "林百貨", c: "culture", lat: 22.9918, lng: 120.2025 }]),
          { status: 200 }
        );
      }
      if (url.endsWith("/pois.json")) {
        return new Response(
          JSON.stringify([{ n: "全家林森店", c: "market", lat: 22.991, lng: 120.21 }]),
          { status: 200 }
        );
      }
      if (url.includes("overpass")) {
        return new Response(
          JSON.stringify({
            elements: [
              {
                type: "node",
                id: 901,
                lat: 22.9922,
                lon: 120.204,
                tags: { name: "開基三官廟", amenity: "place_of_worship" },
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response("Not Found", { status: 404 });
    }) as unknown as typeof fetch;

    const track1 = await syncStaticDatabase(db, { manual: true });
    expect(track1.phase).toBe("updated");
    expect(track1.version).toBe("2027.01.15");
    expect(db.places.some((p) => p.name === "林百貨")).toBe(true);
    expect(db.places.some((p) => p.name === "全家林森店" && p.category === "convenience")).toBe(true);

    const track2 = await syncLocalAreaOverpass(db, 22.992, 120.204, 3000);
    expect(track2.phase).toBe("updated");
    expect(db.places.some((p) => p.name === "開基三官廟" && p.source === "overpass_local")).toBe(true);
  });

  it("handles multi-batch upsert (>80 rows), prefix ranking, toggle off, and invalid JSON errors", async () => {
    const db = seedMemoryDb();
    const bulk = Array.from({ length: 175 }, (_, i) => {
      const lat = 23.0 + i * 0.0001;
      const lng = 120.2;
      const name = `批量景點_${i}`;
      return {
        place_key: buildPlaceKey("culture", lat, lng, name),
        name,
        category: "culture" as const,
        city: "臺南市",
        district: "中西區",
        address: "",
        summary: "",
        lat,
        lng,
        source: "bulk_test",
        updated_at: "2026-12-17T00:00:00Z",
      };
    });

    const written = await upsertPlacesTransaction(db, bulk);
    expect(written).toBe(175);
    expect(db.places.length).toBe(179);

    const toggledOn = await toggleBookmark(db, db.places[0]);
    expect(toggledOn).toBe(true);
    const snapshot = { ...db.bookmarks[0], note: "重要筆記" };
    const toggledOff = await toggleBookmark(db, db.places[0]);
    expect(toggledOff).toBe(false);
    expect(db.bookmarks).toHaveLength(0);
    await restoreBookmark(db, snapshot);
    expect(db.bookmarks).toHaveLength(1);
    expect(db.bookmarks[0].note).toBe("重要筆記");
    await toggleBookmark(db, db.places[0]);
    expect(db.bookmarks).toHaveLength(0);

    await expect(importBookmarksJson(db, "{not-valid-json")).rejects.toThrow("JSON 格式無效");
    await expect(importBookmarksJson(db, JSON.stringify({ bookmarks: [] }))).rejects.toThrow(
      "找不到有效的收藏資料"
    );

    const webDb = await openOfflineDatabase();
    const webTownships = await webDb.query("SELECT * FROM townships");
    expect(webTownships.values?.length).toBe(368);

    expect(normalizeThemeMode("invalid")).toBe("auto");
    expect(nextThemeMode("auto")).toBe("light");
    expect(nextThemeMode("light")).toBe("dark");
    expect(nextThemeMode("dark")).toBe("auto");
    expect(themeModeLabel("light")).toBe("日間");
    await setSetting(db, "theme_mode", "dark");
    expect(await getThemeMode(db)).toBe("dark");
  });

  it("preserves non-empty address/summary on upsert, validates inputs, escapes LIKE, and handles rounding parity", async () => {
    const db = seedMemoryDb();
    // 赤崁樓 currently has address='民族路二段', summary='國定古蹟'
    await upsertPlacesTransaction(db, [
      {
        place_key: "culture|22.9974|120.2025|赤崁樓",
        name: "赤崁樓",
        category: "culture",
        city: "臺南市",
        district: "中西區",
        address: "",
        summary: "",
        lat: 22.9974,
        lng: 120.2025,
        source: "static_cdn_attr",
        updated_at: "2026-12-19T00:00:00Z",
      },
    ]);
    const chihkan = db.places.find((p) => p.name === "赤崁樓");
    expect(chihkan?.address).toBe("民族路二段");
    expect(chihkan?.summary).toBe("國定古蹟");

    // Validation & LIKE escape helpers
    expect(isValidCoord(22.9974, 120.2025)).toBe(true);
    expect(isValidCoord(95, 120.2)).toBe(false);
    expect(isValidCoord(NaN, 120.2)).toBe(false);
    expect(normalizeCategory("unknown_cat", "culture")).toBe("culture");
    expect(escapeLike("100%_test\\x")).toBe("100\\%\\_test\\\\x");
    expect(bboxMarginDeg(1000, 25).lngDeg).toBeGreaterThan(bboxMarginDeg(1000, 22).lngDeg * 0.99);

    // Half-up parity at .xxxx5
    expect(buildPlaceKey("culture", 22.99745, 120.20255, "測試點")).toBe(
      "culture|22.9975|120.2026|測試點"
    );

    // Non-HTTPS CDN url must fail cleanly
    const badUrlRes = await syncStaticDatabase(db, {
      manual: true,
      baseUrl: "http://example.com/data",
    });
    expect(badUrlRes.phase).toBe("error");
    expect(badUrlRes.message).toContain("HTTPS");

    // Invalid coordinates on Overpass sync must fail cleanly
    const badGeoRes = await syncLocalAreaOverpass(db, NaN, 120.2, 3000);
    expect(badGeoRes.phase).toBe("error");

    // compareVersions ignores non-numeric suffixes instead of throwing
    expect(compareVersions("2026.12.19", "2026.12.16")).toBe(1);
    expect(compareVersions("2026.12.19.alpha", "2026.12.19")).toBe(0);

    // Import rejects invalid coordinates & filters cleanly
    const fresh = seedMemoryDb();
    await expect(
      importBookmarksJson(
        fresh,
        JSON.stringify({
          app: "GeoVoice",
          bookmarks: [
            { place_key: "k1", place_name: "無效座標", lat: 999, lng: 120, category: "culture" },
          ],
        })
      )
    ).rejects.toThrow("通過格式驗證");

    // getDatabaseStats counts bookmarks via COUNT(*)
    await toggleBookmark(db, db.places[0]);
    const stats = await getDatabaseStats(db);
    expect(stats.bookmarkCount).toBe(1);
    expect(stats.totalPlaces).toBe(db.places.length);
  });

  it("delays last_auto_sync_at on failed static CDN download so cooldown is not burned", async () => {
    const db = seedMemoryDb();
    await setSetting(db, "data_version", "2026.12.16");

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/data_version.json")) {
        return new Response(
          JSON.stringify({
            version: "2027.02.01",
            updatedAt: "2027-02-01T00:00:00Z",
            attractionsCount: 1,
            poisCount: 1,
          }),
          { status: 200 }
        );
      }
      return new Response("Server Error", { status: 500 });
    }) as unknown as typeof fetch;

    const res = await syncStaticDatabase(db, { manual: true });
    expect(res.phase).toBe("error");
    expect(db.settings.get("last_auto_sync_at")).toBeUndefined();
    expect(db.settings.get("data_version")?.value).toBe("2026.12.16");
  });

  it("formats bearing, branch, road hint, and reference landmark disambiguation for list cards", async () => {
    // Bearing checks (Tainan center -> north, east, southeast)
    expect(formatCardinalDirection(computeBearingDeg(22.99, 120.2, 23.0, 120.2))).toBe("北");
    expect(formatCardinalDirection(computeBearingDeg(22.99, 120.2, 22.99, 120.21))).toBe("東");
    expect(formatCardinalDirection(computeBearingDeg(22.99, 120.2, 22.98, 120.21))).toBe("東南");
    expect(
      formatDistanceWithBearing({ lat: 22.99, lng: 120.21, distanceM: 240, city: "臺南市" }, 22.99, 120.2)
    ).toBe("東 240 m");
    expect(extractRoadHint("民族路二段212號")).toBe("民族路二段");
    expect(extractRoadHint("勝學路260巷5號3樓")).toBe("勝學路260巷");
    expect(extractRoadHint("西門路四段15")).toBe("西門路四段");
    expect(formatAddressDisplay("西門路四段15")).toBe("西門路四段15號");
    expect(formatAddressDisplay("復興南路一段295巷32")).toBe("復興南路一段295巷32號");
    expect(formatAddressDisplay("民族路二段212號")).toBe("民族路二段212號");
    expect(normalizeBranchDisplay("全家便利商店", "全家芳苑王功店")).toBe("芳苑王功店");
    expect(normalizeBranchDisplay("7-Eleven", "民族門市")).toBe("民族門市");
    expect(normalizeTaiwanCity("台北市")).toBe("臺北市");
    expect(normalizeTaiwanCity("Hualien City")).toBe("");
    expect(normalizeTaiwanCity("吉安鄉")).toBe("");

    const db = seedMemoryDb();
    await upsertPlacesTransaction(db, [
      {
        place_key: "convenience|22.9971|120.2031|7-Eleven",
        name: "7-Eleven",
        branch: "民族門市",
        category: "convenience",
        city: "臺南市",
        district: "中西區",
        address: "民族路二段212號",
        summary: "",
        lat: 22.9971,
        lng: 120.2031,
        source: "bundled_pois",
        updated_at: "2026-12-22T00:00:00Z",
      },
      {
        place_key: "convenience|22.9979|120.2039|7-Eleven",
        name: "7-Eleven",
        branch: "",
        category: "convenience",
        city: "臺南市",
        district: "中西區",
        address: "",
        summary: "",
        lat: 22.9979,
        lng: 120.2039,
        source: "bundled_pois",
        updated_at: "2026-12-22T00:00:00Z",
      },
    ]);

    // Search matches branch name
    const byBranch = await searchPlacesOffline(db, { keyword: "民族門市", limit: 10 });
    expect(byBranch.some((p) => p.name === "7-Eleven" && p.branch === "民族門市")).toBe(true);

    // Branch takes priority in title
    const withBranch = db.places.find((p) => p.branch === "民族門市")!;
    const withoutBranch = db.places.find((p) => p.name === "7-Eleven" && !p.branch)!;
    const nameCounts = countPlaceNames(db.places);
    expect(isDuplicateInList(withoutBranch, nameCounts)).toBe(true);

    const dispBranch = buildPlaceDisplayText(withBranch, { isDuplicate: true });
    expect(dispBranch.title).toBe("7-Eleven · 民族門市");
    expect(dispBranch.locationText).toBe("臺南市 中西區 民族路二段212號");

    // Nearest landmark fallback when branch and address are empty
    const landmark = resolveReferenceLandmark(withoutBranch, db.places, 600);
    expect(landmark?.name).toBe("赤崁樓");
    const dispFallback = buildPlaceDisplayText(withoutBranch, { isDuplicate: true, landmark });
    expect(dispFallback.title).toBe("7-Eleven（近 赤崁樓）");
    expect(dispFallback.locationText).toContain("距 赤崁樓");

    // Bookmark preserves branch & address
    await toggleBookmark(db, withBranch);
    const savedBm = db.bookmarks.find((b) => b.place_key === withBranch.place_key);
    expect(savedBm?.branch).toBe("民族門市");
    expect(savedBm?.address).toBe("民族路二段212號");

    // Landmark disambiguation must skip isolated subway exits
    const withExit = [
      ...db.places,
      {
        place_key: "transit|22.9978|120.2038|1號出入口",
        name: "1號出入口",
        category: "transit" as const,
        city: "臺南市",
        district: "中西區",
        address: "",
        summary: "",
        lat: 22.9978,
        lng: 120.2038,
        source: "test",
        updated_at: "2026-12-22T00:00:00Z",
      },
    ];
    expect(resolveReferenceLandmark(withoutBranch, withExit, 600)?.name).toBe("赤崁樓");

    // Guide engine renders branch + normalized house number
    const guideWithBranch = buildOfflineGuide({
      township: { city: "臺南市", district: "中西區", lat: 22.997, lng: 120.202 },
      places: [
        { ...withBranch, address: "西門路四段15", distanceM: 120 },
        { ...db.places[0], summary: "", address: "西門路四段15", distanceM: 200 },
      ],
      radiusM: 500,
    });
    expect(guideWithBranch.bullets[3]).toContain("7-Eleven · 民族門市");
    expect(guideWithBranch.bullets[1]).toContain("西門路四段15號");
  });

  it("deduplicates nearby OSM node/way and culture+park overlaps without merging transit or distinct chains", () => {
    const sample = [
      // Same culture temple 4.5m apart crossing 0.0001 rounding boundary -> merge & keep summary
      {
        place_key: "culture|23.0402|120.2284|洲仔尾保寧宮",
        name: "洲仔尾保寧宮",
        category: "culture" as const,
        city: "臺南市",
        district: "永康區",
        address: "",
        summary: "",
        lat: 23.04015,
        lng: 120.22842,
        source: "osm",
        updated_at: "2026-12-23T00:00:00Z",
        distanceM: 50,
      },
      {
        place_key: "culture|23.0401|120.2284|洲仔尾保寧宮",
        name: "洲仔尾保寧宮",
        category: "culture" as const,
        city: "臺南市",
        district: "永康區",
        address: "保寧路1號",
        summary: "歷史廟宇",
        lat: 23.04012,
        lng: 120.22839,
        source: "osm",
        updated_at: "2026-12-23T00:00:00Z",
        distanceM: 54,
      },
      // Cross-category culture + park within 80m -> merge into culture
      {
        place_key: "park|22.9880|120.2070|延平郡王祠",
        name: "延平郡王祠",
        category: "park" as const,
        city: "臺南市",
        district: "中西區",
        address: "",
        summary: "",
        lat: 22.988,
        lng: 120.207,
        source: "osm",
        updated_at: "2026-12-23T00:00:00Z",
        distanceM: 120,
      },
      {
        place_key: "culture|22.9883|120.2070|延平郡王祠",
        name: "延平郡王祠",
        category: "culture" as const,
        city: "臺南市",
        district: "中西區",
        address: "開山路152號",
        summary: "國定古蹟",
        lat: 22.9883,
        lng: 120.207,
        source: "osm",
        updated_at: "2026-12-23T00:00:00Z",
        distanceM: 140,
      },
      // Culture + transit (善導寺 temple & MRT) -> MUST stay separate
      {
        place_key: "culture|25.0445|121.5229|善導寺",
        name: "善導寺",
        category: "culture" as const,
        city: "臺北市",
        district: "中正區",
        address: "",
        summary: "",
        lat: 25.0445,
        lng: 121.5229,
        source: "osm",
        updated_at: "2026-12-23T00:00:00Z",
        distanceM: 200,
      },
      {
        place_key: "transit|25.0448|121.5232|善導寺",
        name: "善導寺",
        category: "transit" as const,
        city: "臺北市",
        district: "中正區",
        address: "",
        summary: "",
        lat: 25.0448,
        lng: 121.5232,
        source: "osm",
        updated_at: "2026-12-23T00:00:00Z",
        distanceM: 220,
      },
      // Two unbranched 7-Eleven stores 90m apart -> MUST stay separate (>20m)
      {
        place_key: "convenience|25.0400|121.5200|7-Eleven",
        name: "7-Eleven",
        category: "convenience" as const,
        city: "臺北市",
        district: "中正區",
        address: "",
        summary: "",
        lat: 25.04,
        lng: 121.52,
        source: "osm",
        updated_at: "2026-12-23T00:00:00Z",
        distanceM: 300,
      },
      {
        place_key: "convenience|25.0408|121.5200|7-Eleven",
        name: "7-Eleven",
        category: "convenience" as const,
        city: "臺北市",
        district: "中正區",
        address: "",
        summary: "",
        lat: 25.0408,
        lng: 121.52,
        source: "osm",
        updated_at: "2026-12-23T00:00:00Z",
        distanceM: 390,
      },
    ];

    const deduped = deduplicatePlaces(sample);
    expect(deduped).toHaveLength(6);
    const baoNing = deduped.find((p) => p.name === "洲仔尾保寧宮");
    expect(baoNing?.summary).toBe("歷史廟宇");
    expect(baoNing?.distanceM).toBe(50);
    const koxinga = deduped.find((p) => p.name === "延平郡王祠");
    expect(koxinga?.category).toBe("culture");
    expect(koxinga?.address).toBe("開山路152號");
    expect(deduped.filter((p) => p.name === "善導寺")).toHaveLength(2);
    expect(deduped.filter((p) => p.name === "7-Eleven")).toHaveLength(2);
  });
});
