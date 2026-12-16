import { describe, expect, it } from 'vitest';
import {
  evaluateGuideContext,
  isTaiwanHolidayOrWeekend,
} from '../guideContextService';
import { SpatialEnvironmentData } from '../locationService';

function makeBaseEnv(
  overrides: Partial<SpatialEnvironmentData> = {}
): SpatialEnvironmentData {
  return {
    sensor: {
      lat: 23.0,
      lng: 120.2,
      accuracyM: 10,
      headingDeg: 0,
      compassCalibrated: true,
      canUseDirectionalLock: true,
      rawSpeedKmh: 0,
      filteredSpeedKmh: 0,
      isHighSpeed: false,
      timestamp: Date.now(),
    },
    address: {
      city: '台南市',
      district: '中西區',
      road: '中正路',
      suburb: '',
      displayName: '台南市中西區中正路',
      roadClass: 'local',
      roadTypeLabel: '一般道路',
    },
    weather: {
      temperatureC: 25,
      precipitationMm: 0,
      isRaining: false,
      summary: '晴時多雲',
    },
    commercialCount: 3,
    wikiLandmarks: [],
    culturalPois: [],
    hotspotPois: [],
    livingFacilities: [],
    cacheHit: false,
    ...overrides,
  };
}

describe('guideContextService', () => {
  describe('isTaiwanHolidayOrWeekend', () => {
    it('identifies weekends correctly', () => {
      expect(isTaiwanHolidayOrWeekend(new Date('2026-01-03T10:00:00'))).toBe(true);
      expect(isTaiwanHolidayOrWeekend(new Date('2026-01-04T10:00:00'))).toBe(true);
    });

    it('identifies 2026-2027 Taiwan public holidays correctly', () => {
      expect(isTaiwanHolidayOrWeekend(new Date('2026-02-17T10:00:00'))).toBe(true);
      expect(isTaiwanHolidayOrWeekend(new Date('2026-10-10T10:00:00'))).toBe(true);
      expect(isTaiwanHolidayOrWeekend(new Date('2027-02-06T10:00:00'))).toBe(true);
    });

    it('returns false on normal weekdays', () => {
      expect(isTaiwanHolidayOrWeekend(new Date('2026-01-05T10:00:00'))).toBe(false);
      expect(isTaiwanHolidayOrWeekend(new Date('2026-05-12T10:00:00'))).toBe(false);
    });
  });

  describe('evaluateGuideContext', () => {
    it('detects 文史古蹟區 when >= 2 cultural POIs or wiki landmarks exist', () => {
      const env = makeBaseEnv({
        culturalPois: [
          {
            id: 'c1',
            name: '赤崁樓',
            category: 'culture',
            lat: 23.0,
            lng: 120.2,
            distanceM: 120,
            bearingDeg: 0,
            angleDiffDeg: 5,
            isInSight: true,
            relativeDirection: '正前方',
          },
          {
            id: 'c2',
            name: '祀典武廟',
            category: 'culture',
            lat: 23.0,
            lng: 120.2,
            distanceM: 180,
            bearingDeg: 90,
            angleDiffDeg: 90,
            isInSight: false,
            relativeDirection: '右側',
          },
        ],
      });

      const ctx = evaluateGuideContext(new Date('2026-01-03T14:00:00'), env);

      expect(ctx.districtVibe).toBe('文史古蹟區');
      expect(ctx.atmosphereTone).toBe('heritage');
      expect(ctx.isHolidayOrWeekend).toBe(true);
      expect(ctx.calendarLabel).toBe('假日漫遊時段');
      expect(ctx.nearestLandmarkHint).toBe('推薦首站：120m「赤崁樓」');
    });

    it('detects 商圈美食帶 and applies evening shopping walk badge', () => {
      const env = makeBaseEnv({
        commercialCount: 12,
        address: {
          city: '台北市',
          district: '大安區',
          road: '忠孝東路四段',
          suburb: '',
          displayName: '台北市大安區忠孝東路四段',
          roadClass: 'arterial',
          roadTypeLabel: '主要幹道',
        },
      });

      const ctx = evaluateGuideContext(new Date('2026-01-05T19:30:00'), env);

      expect(ctx.districtVibe).toBe('商圈美食帶');
      expect(ctx.atmosphereTone).toBe('vibrant');
      expect(ctx.walkBadge).toBe('傍晚夜間商圈散步');
      expect(ctx.calendarLabel).toBe('平日街區時段');
      expect(ctx.roadAdvice).toContain('主要幹道沿線');
    });

    it('detects 公園綠意區 and applies morning green walk badge and rainy fallback', () => {
      const parks = [
        {
          id: 'p1',
          name: '台南公園',
          category: 'park' as const,
          lat: 23.0,
          lng: 120.2,
          distanceM: 90,
          bearingDeg: 270,
          angleDiffDeg: 90,
          isInSight: false,
          relativeDirection: '左側' as const,
        },
        {
          id: 'p2',
          name: '中山公園',
          category: 'park' as const,
          lat: 23.0,
          lng: 120.2,
          distanceM: 250,
          bearingDeg: 180,
          angleDiffDeg: 180,
          isInSight: false,
          relativeDirection: '後方' as const,
        },
      ];

      const morningCtx = evaluateGuideContext(
        new Date('2026-01-05T07:30:00'),
        makeBaseEnv({ livingFacilities: parks })
      );
      expect(morningCtx.districtVibe).toBe('公園綠意區');
      expect(morningCtx.walkBadge).toBe('早晨綠意散步推薦');
      expect(morningCtx.nearestLandmarkHint).toBe('推薦首站：90m「台南公園」');

      const rainyCtx = evaluateGuideContext(
        new Date('2026-01-05T07:30:00'),
        makeBaseEnv({
          livingFacilities: parks,
          weather: {
            temperatureC: 22,
            precipitationMm: 5,
            isRaining: true,
            summary: '陣雨',
          },
          address: {
            city: '台南市',
            district: '中西區',
            road: '神農街',
            suburb: '',
            displayName: '台南市中西區神農街',
            roadClass: 'alley',
            roadTypeLabel: '巷弄',
          },
        })
      );
      expect(rainyCtx.walkBadge).toBe('雨天室內與騎樓備案');
      expect(rainyCtx.vibeSummary).toContain('有雨');
      expect(rainyCtx.roadAdvice).toContain('巷弄街區');
    });

    it('detects 交通樞紐區 and falls back to 在地生活圈 with null landmark hint', () => {
      const transitCtx = evaluateGuideContext(
        new Date('2026-01-05T14:00:00'),
        makeBaseEnv({
          hotspotPois: [
            {
              id: 't1',
              name: '台南車站',
              category: 'transit',
              lat: 23.0,
              lng: 120.2,
              distanceM: 150,
              bearingDeg: 0,
              angleDiffDeg: 0,
              isInSight: true,
              relativeDirection: '正前方',
            },
          ],
        })
      );
      expect(transitCtx.districtVibe).toBe('交通樞紐區');
      expect(transitCtx.atmosphereTone).toBe('vibrant');

      const calmCtx = evaluateGuideContext(
        new Date('2026-01-05T14:00:00'),
        makeBaseEnv()
      );
      expect(calmCtx.districtVibe).toBe('在地生活圈');
      expect(calmCtx.atmosphereTone).toBe('calm');
      expect(calmCtx.nearestLandmarkHint).toBeNull();
    });
  });
});
