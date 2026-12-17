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

import { buildPlaceKey, haversineDistanceM, resolveOfflineTownship } from "../src/geo.js";
import { buildOfflineGuide, isTaiwanHolidayOrWeekend } from "../src/guide_engine.js";
import { exportBookmarksJson, importBookmarksJson } from "../src/native/backup.js";
import {
  findNearbyPlaces,
  getThemeMode,
  MemoryGeoDb,
  openOfflineDatabase,
  searchPlacesOffline,
  setSetting,
  toggleBookmark,
  upsertPlacesTransaction,
} from "../src/native/db.js";
import { syncLocalAreaOverpass, syncStaticDatabase } from "../src/native/updater.js";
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
    const toggledOff = await toggleBookmark(db, db.places[0]);
    expect(toggledOff).toBe(false);
    expect(db.bookmarks).toHaveLength(0);

    await expect(importBookmarksJson(db, "{not-valid-json")).rejects.toThrow("JSON 格式無效");
    await expect(importBookmarksJson(db, JSON.stringify({ bookmarks: [] }))).rejects.toThrow(
      "找不到有效的收藏資料"
    );

    const webDb = await openOfflineDatabase();
    const webTownships = await webDb.query("SELECT * FROM townships");
    expect(webTownships.values?.length).toBe(135);

    expect(normalizeThemeMode("invalid")).toBe("auto");
    expect(nextThemeMode("auto")).toBe("light");
    expect(nextThemeMode("light")).toBe("dark");
    expect(nextThemeMode("dark")).toBe("auto");
    expect(themeModeLabel("light")).toBe("日間");
    await setSetting(db, "theme_mode", "dark");
    expect(await getThemeMode(db)).toBe("dark");
  });
});
