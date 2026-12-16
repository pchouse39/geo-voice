import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SPATIAL_CONFIG } from '../spatialConfig';

vi.mock('expo-location', () => ({
  Accuracy: {
    BestForNavigation: 6,
  },
  getCurrentPositionAsync: vi.fn(),
  getHeadingAsync: vi.fn(),
}));

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => undefined),
    removeItem: vi.fn(async () => undefined),
  },
}));

vi.mock('../localPoiService', () => ({
  findOfflinePois: vi.fn(() => ({
    hotspotPois: [],
    livingFacilities: [],
  })),
}));

vi.mock('../localAttractionService', () => ({
  findOfflineAttractions: vi.fn(() => ({
    culturalPois: [],
    parkAndMarketPois: [],
  })),
}));

type LocationServiceModule = typeof import('../locationService');
type ExpoLocationMock = {
  getCurrentPositionAsync: ReturnType<typeof vi.fn>;
  getHeadingAsync: ReturnType<typeof vi.fn>;
};

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeNominatimPayload(road = '信義路五段') {
  return {
    type: 'primary',
    address: {
      city: '台北市',
      city_district: '信義區',
      road,
      suburb: '西村里',
    },
  };
}

function makeWikiPayload(
  items: Array<{ pageid: number; title: string; lat: number; lon: number }> = []
) {
  return {
    query: {
      geosearch: items,
    },
  };
}

function makeWeatherPayload(temp = 26, precip = 0, code = 0) {
  return {
    current: {
      temperature_2m: temp,
      precipitation: precip,
      rain: precip,
      weather_code: code,
    },
  };
}

function makeOverpassPayload(
  elements: Array<{
    type: string;
    id: number;
    lat?: number;
    lon?: number;
    center?: { lat: number; lon: number };
    tags?: Record<string, string>;
  }> = []
) {
  return { elements };
}

describe('locationService', () => {
  let locService: LocationServiceModule;
  let expoLocation: ExpoLocationMock;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T12:00:00.000Z'));

    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    expoLocation = (await import('expo-location')) as unknown as ExpoLocationMock;
    expoLocation.getCurrentPositionAsync.mockReset();
    expoLocation.getHeadingAsync.mockReset();

    locService = await import('../locationService');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  describe('calculateBearing', () => {
    it('computes cardinal bearings normalized to [0, 360)', () => {
      expect(locService.calculateBearing(25.0, 121.5, 25.1, 121.5)).toBeCloseTo(
        0,
        1
      );
      expect(locService.calculateBearing(0, 0, 0, 1)).toBeCloseTo(90, 1);
      expect(locService.calculateBearing(25.1, 121.5, 25.0, 121.5)).toBeCloseTo(
        180,
        1
      );
      expect(locService.calculateBearing(0, 1, 0, 0)).toBeCloseTo(270, 1);
    });
  });

  describe('calculateAngleDifference', () => {
    it('computes shortest angular difference including 0/360 wrap-around', () => {
      expect(locService.calculateAngleDifference(90, 90)).toBe(0);
      expect(locService.calculateAngleDifference(350, 10)).toBe(20);
      expect(locService.calculateAngleDifference(10, 350)).toBe(20);
      expect(locService.calculateAngleDifference(0, 180)).toBe(180);
      expect(locService.calculateAngleDifference(90, 270)).toBe(180);
      expect(locService.calculateAngleDifference(400, 40)).toBe(0);
      expect(locService.calculateAngleDifference(10, 200)).toBe(170);
    });
  });

  describe('getRelativeDirectionLabel', () => {
    it('returns null when headingDeg is null', () => {
      expect(locService.getRelativeDirectionLabel(null, 90)).toBeNull();
    });

    it('maps relative angles to 正前方, 右側, 後方, and 左側', () => {
      expect(locService.getRelativeDirectionLabel(0, 0)).toBe('正前方');
      expect(locService.getRelativeDirectionLabel(0, 45)).toBe('正前方');
      expect(locService.getRelativeDirectionLabel(0, 315)).toBe('正前方');
      expect(locService.getRelativeDirectionLabel(350, 20)).toBe('正前方');

      expect(locService.getRelativeDirectionLabel(0, 46)).toBe('右側');
      expect(locService.getRelativeDirectionLabel(0, 90)).toBe('右側');
      expect(locService.getRelativeDirectionLabel(0, 135)).toBe('右側');

      expect(locService.getRelativeDirectionLabel(0, 136)).toBe('後方');
      expect(locService.getRelativeDirectionLabel(0, 180)).toBe('後方');
      expect(locService.getRelativeDirectionLabel(0, 224)).toBe('後方');

      expect(locService.getRelativeDirectionLabel(0, 225)).toBe('左側');
      expect(locService.getRelativeDirectionLabel(0, 270)).toBe('左側');
      expect(locService.getRelativeDirectionLabel(0, 314)).toBe('左側');
    });
  });

  describe('getSpatialEnvironment', () => {
    function setupDefaultApiMocks(options?: {
      wikiItems?: Array<{ pageid: number; title: string; lat: number; lon: number }>;
      overpassElements?: Array<{
        type: string;
        id: number;
        lat?: number;
        lon?: number;
        center?: { lat: number; lon: number };
        tags?: Record<string, string>;
      }>;
    }) {
      const wikiItems = options?.wikiItems ?? [
        { pageid: 1, title: '台北101', lat: 25.034, lon: 121.5654 },
      ];
      const overpassElements = options?.overpassElements ?? [
        {
          type: 'way',
          id: 100,
          center: { lat: 25.033, lon: 121.5665 },
          tags: { name: '松山文創古蹟', historic: 'monument' },
        },
      ];

      fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith(SPATIAL_CONFIG.NOMINATIM_REVERSE_URL)) {
          return makeJsonResponse(makeNominatimPayload());
        }
        if (url.startsWith(SPATIAL_CONFIG.WIKI_GEOSEARCH_URL)) {
          if (url.includes('prop=extracts')) {
            return makeJsonResponse({ query: { pages: {} } });
          }
          return makeJsonResponse(makeWikiPayload(wikiItems));
        }
        if (url.startsWith(SPATIAL_CONFIG.OPEN_METEO_URL)) {
          return makeJsonResponse(makeWeatherPayload());
        }
        if (SPATIAL_CONFIG.OVERPASS_ENDPOINTS.includes(url)) {
          return makeJsonResponse(makeOverpassPayload(overpassElements));
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
      });
    }

    it('disables directional lock when GPS accuracy > 25m', async () => {
      setupDefaultApiMocks();
      expoLocation.getCurrentPositionAsync.mockResolvedValue({
        coords: { latitude: 25.033, longitude: 121.5654, accuracy: 26, speed: 0 },
      });
      expoLocation.getHeadingAsync.mockResolvedValue({
        trueHeading: 0,
        magHeading: 0,
        accuracy: 3,
      });

      const env = await locService.getSpatialEnvironment();

      expect(env.sensor.accuracyM).toBe(26);
      expect(env.sensor.compassCalibrated).toBe(true);
      expect(env.sensor.canUseDirectionalLock).toBe(false);
      expect(env.wikiLandmarks[0].isInSight).toBe(false);
      expect(env.culturalPois[0].isInSight).toBe(false);
    });

    it('disables directional lock when compass is uncalibrated', async () => {
      setupDefaultApiMocks();
      expoLocation.getCurrentPositionAsync.mockResolvedValue({
        coords: { latitude: 25.033, longitude: 121.5654, accuracy: 10, speed: 0 },
      });
      expoLocation.getHeadingAsync.mockResolvedValue({
        trueHeading: 0,
        magHeading: 0,
        accuracy: 0,
      });

      const env = await locService.getSpatialEnvironment();

      expect(env.sensor.accuracyM).toBe(10);
      expect(env.sensor.compassCalibrated).toBe(false);
      expect(env.sensor.headingDeg).toBeNull();
      expect(env.sensor.canUseDirectionalLock).toBe(false);
      expect(env.wikiLandmarks[0].isInSight).toBe(false);
      expect(env.wikiLandmarks[0].relativeDirection).toBeNull();
    });

    it('applies 3-tier speed spike filter and resets EMA on red-light stop < 5 km/h', async () => {
      setupDefaultApiMocks();
      expoLocation.getHeadingAsync.mockResolvedValue({
        trueHeading: 0,
        magHeading: 0,
        accuracy: 3,
      });

      // 1. Physical speed spike (> 150 km/h) on first sample is rejected by Tier 2
      expoLocation.getCurrentPositionAsync.mockResolvedValueOnce({
        coords: { latitude: 25.033, longitude: 121.5654, accuracy: 10, speed: 50 }, // 180 km/h
      });
      const step1 = await locService.getSpatialEnvironment();
      expect(step1.sensor.rawSpeedKmh).toBe(180);
      expect(step1.sensor.filteredSpeedKmh).toBe(0);
      expect(step1.sensor.isHighSpeed).toBe(false);

      // 2. Valid high speed: 12 m/s (43.2 km/h) after moving ~60m in 5s
      vi.advanceTimersByTime(5000);
      expoLocation.getCurrentPositionAsync.mockResolvedValueOnce({
        coords: { latitude: 25.03354, longitude: 121.5654, accuracy: 10, speed: 12 }, // ~43.2 km/h
      });
      const step2 = await locService.getSpatialEnvironment();
      expect(step2.sensor.rawSpeedKmh).toBeCloseTo(43.2, 1);
      expect(step2.sensor.filteredSpeedKmh).toBeCloseTo(43.2, 1);
      expect(step2.sensor.isHighSpeed).toBe(true);

      // 3. Tier 3 delta > 35 km/h blend + EMA: instant speed 28 m/s (100.8 km/h) while displacement ~43.2 km/h
      vi.advanceTimersByTime(5000);
      expoLocation.getCurrentPositionAsync.mockResolvedValueOnce({
        coords: { latitude: 25.03408, longitude: 121.5654, accuracy: 10, speed: 28 },
      });
      const step3 = await locService.getSpatialEnvironment();
      // Blended candidate = 100.8 * 0.4 + ~43.2 * 0.6 = ~66.2; EMA = 0.35 * 66.2 + 0.65 * 43.2 = ~51.3
      expect(step3.sensor.filteredSpeedKmh).toBeGreaterThan(45);
      expect(step3.sensor.filteredSpeedKmh).toBeLessThan(60);
      expect(step3.sensor.isHighSpeed).toBe(true);

      // 4. Red-light stop (< 5 km/h) immediately resets EMA instead of decaying slowly
      vi.advanceTimersByTime(5000);
      expoLocation.getCurrentPositionAsync.mockResolvedValueOnce({
        coords: { latitude: 25.03408, longitude: 121.5654, accuracy: 10, speed: 0.5 }, // 1.8 km/h
      });
      const step4 = await locService.getSpatialEnvironment();
      expect(step4.sensor.rawSpeedKmh).toBeCloseTo(1.8, 1);
      expect(step4.sensor.filteredSpeedKmh).toBeCloseTo(1.8, 1);
      expect(step4.sensor.isHighSpeed).toBe(false);
    });

    it('hits 50m / 5min spatial cache without fetching and recomputes distance and bearing', async () => {
      setupDefaultApiMocks({
        wikiItems: [
          { pageid: 1, title: '北方地標', lat: 25.034, lon: 121.5654 },
        ],
        overpassElements: [
          {
            type: 'node',
            id: 200,
            lat: 25.033,
            lon: 121.5665,
            tags: { name: '東方古廟', amenity: 'place_of_worship' },
          },
        ],
      });

      // Initial fetch at (25.0330, 121.5654) facing North (0°)
      expoLocation.getCurrentPositionAsync.mockResolvedValueOnce({
        coords: { latitude: 25.033, longitude: 121.5654, accuracy: 10, speed: 0 },
      });
      expoLocation.getHeadingAsync.mockResolvedValueOnce({
        trueHeading: 0,
        magHeading: 0,
        accuracy: 3,
      });

      const first = await locService.getSpatialEnvironment();
      expect(first.cacheHit).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(5);
      expect(first.wikiLandmarks[0].isInSight).toBe(true);
      expect(first.wikiLandmarks[0].relativeDirection).toBe('正前方');
      expect(first.culturalPois[0].isInSight).toBe(false);
      expect(first.culturalPois[0].relativeDirection).toBe('右側');

      const initialWikiDist = first.wikiLandmarks[0].distanceM;

      // Move ~22m North (within 50m) after 60s (within 5min) and turn East (90°)
      vi.advanceTimersByTime(60_000);
      expoLocation.getCurrentPositionAsync.mockResolvedValueOnce({
        coords: { latitude: 25.0332, longitude: 121.5654, accuracy: 10, speed: 0 },
      });
      expoLocation.getHeadingAsync.mockResolvedValueOnce({
        trueHeading: 90,
        magHeading: 90,
        accuracy: 3,
      });

      const cached = await locService.getSpatialEnvironment();
      expect(cached.cacheHit).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(5); // No new network requests
      expect(cached.wikiLandmarks[0].distanceM).toBeLessThan(initialWikiDist);
      expect(cached.wikiLandmarks[0].isInSight).toBe(false);
      expect(cached.wikiLandmarks[0].relativeDirection).toBe('左側');
      expect(cached.culturalPois[0].isInSight).toBe(true);
      expect(cached.culturalPois[0].relativeDirection).toBe('正前方');
    });

    it('falls back from primary Overpass endpoint to mirror endpoint', async () => {
      const overpassCalls: string[] = [];

      fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith(SPATIAL_CONFIG.NOMINATIM_REVERSE_URL)) {
          return makeJsonResponse(makeNominatimPayload());
        }
        if (url.startsWith(SPATIAL_CONFIG.WIKI_GEOSEARCH_URL)) {
          return makeJsonResponse(makeWikiPayload([]));
        }
        if (url.startsWith(SPATIAL_CONFIG.OPEN_METEO_URL)) {
          return makeJsonResponse(makeWeatherPayload());
        }
        if (url === SPATIAL_CONFIG.OVERPASS_ENDPOINTS[0]) {
          overpassCalls.push(url);
          return new Response('Overpass Busy', { status: 504 });
        }
        if (url === SPATIAL_CONFIG.OVERPASS_ENDPOINTS[1]) {
          overpassCalls.push(url);
          return makeJsonResponse(
            makeOverpassPayload([
              {
                type: 'node',
                id: 301,
                lat: 25.0331,
                lon: 121.5655,
                tags: { name: '捷運台北101站', railway: 'station' },
              },
              {
                type: 'node',
                id: 302,
                lat: 25.0332,
                lon: 121.5656,
                tags: { amenity: 'cafe' },
              },
            ])
          );
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
      });

      expoLocation.getCurrentPositionAsync.mockResolvedValue({
        coords: { latitude: 25.033, longitude: 121.5654, accuracy: 10, speed: 0 },
      });
      expoLocation.getHeadingAsync.mockResolvedValue({
        trueHeading: 0,
        magHeading: 0,
        accuracy: 3,
      });

      const env = await locService.getSpatialEnvironment();

      expect(overpassCalls).toEqual([
        SPATIAL_CONFIG.OVERPASS_ENDPOINTS[0],
        SPATIAL_CONFIG.OVERPASS_ENDPOINTS[1],
      ]);
      expect(env.hotspotPois).toHaveLength(1);
      expect(env.hotspotPois[0].name).toBe('捷運台北101站');
      expect(env.hotspotPois[0].category).toBe('transit');
      expect(env.commercialCount).toBe(1);
    });

    it('caches Nominatim-only response when Overpass fails and retries only Overpass after 60s', async () => {
      let overpassShouldFail = true;
      const calledUrls: string[] = [];

      fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
        const url = String(input);
        calledUrls.push(url);
        if (url.startsWith(SPATIAL_CONFIG.NOMINATIM_REVERSE_URL)) {
          return makeJsonResponse(makeNominatimPayload('忠孝東路四段'));
        }
        if (url.startsWith(SPATIAL_CONFIG.WIKI_GEOSEARCH_URL)) {
          return makeJsonResponse(makeWikiPayload([]));
        }
        if (url.startsWith(SPATIAL_CONFIG.OPEN_METEO_URL)) {
          return makeJsonResponse(makeWeatherPayload());
        }
        if (SPATIAL_CONFIG.OVERPASS_ENDPOINTS.includes(url)) {
          if (overpassShouldFail) {
            return new Response('Too Many Requests', { status: 429 });
          }
          return makeJsonResponse(
            makeOverpassPayload([
              {
                type: 'node',
                id: 401,
                lat: 25.0415,
                lon: 121.551,
                tags: { name: '忠孝敦化站', station: 'subway' },
              },
            ])
          );
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
      });

      expoLocation.getCurrentPositionAsync.mockResolvedValue({
        coords: { latitude: 25.0414, longitude: 121.551, accuracy: 10, speed: 0 },
      });
      expoLocation.getHeadingAsync.mockResolvedValue({
        trueHeading: 0,
        magHeading: 0,
        accuracy: 3,
      });

      // 1. Initial call: Nominatim succeeds, both Overpass endpoints fail
      const first = await locService.getSpatialEnvironment();
      expect(first.cacheHit).toBe(false);
      expect(first.address.road).toBe('忠孝東路四段');
      expect(first.hotspotPois).toHaveLength(0);

      // 2. Call within 60s (+10s): hits cache, does NOT retry Overpass or Nominatim
      calledUrls.length = 0;
      vi.advanceTimersByTime(10_000);
      const second = await locService.getSpatialEnvironment();
      expect(second.cacheHit).toBe(true);
      expect(calledUrls).toHaveLength(0);

      // 3. Call >= 60s (+55s, total +65s < 5min): hits cache, retries ONLY Overpass
      overpassShouldFail = false;
      vi.advanceTimersByTime(55_000);
      const third = await locService.getSpatialEnvironment();
      expect(third.cacheHit).toBe(true);
      expect(calledUrls).toEqual([SPATIAL_CONFIG.OVERPASS_ENDPOINTS[0]]);
      expect(third.hotspotPois).toHaveLength(1);
      expect(third.hotspotPois[0].name).toBe('忠孝敦化站');
    });
  });
});
