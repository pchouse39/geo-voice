import { SpatialEnvironmentData } from './locationService';

export type DistrictVibe =
  | '文史古蹟區'
  | '商圈美食帶'
  | '公園綠意區'
  | '交通樞紐區'
  | '在地生活圈';

export type AtmosphereTone = 'heritage' | 'vibrant' | 'calm';

export interface GuideContext {
  districtVibe: DistrictVibe;
  atmosphereTone: AtmosphereTone;
  walkBadge: string;
  vibeSummary: string;
  isHolidayOrWeekend: boolean;
  calendarLabel: string;
  roadAdvice: string;
  nearestLandmarkHint: string | null;
}

// 台灣 2026–2027 國定假日（YYYY-MM-DD），免 API 離線判別假日模式
const TAIWAN_HOLIDAYS = new Set<string>([
  // 2026
  '2026-01-01',
  '2026-02-16',
  '2026-02-17',
  '2026-02-18',
  '2026-02-19',
  '2026-02-20',
  '2026-02-28',
  '2026-04-03',
  '2026-04-04',
  '2026-04-05',
  '2026-04-06',
  '2026-05-01',
  '2026-06-19',
  '2026-09-25',
  '2026-10-10',
  // 2027
  '2027-01-01',
  '2027-02-05',
  '2027-02-06',
  '2027-02-07',
  '2027-02-08',
  '2027-02-09',
  '2027-02-28',
  '2027-04-04',
  '2027-04-05',
  '2027-05-01',
  '2027-06-09',
  '2027-09-15',
  '2027-10-10',
]);

export function isTaiwanHolidayOrWeekend(date: Date): boolean {
  const day = date.getDay();
  if (day === 0 || day === 6) return true;
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return TAIWAN_HOLIDAYS.has(`${yyyy}-${mm}-${dd}`);
}

/**
 * 依據周邊景點、維基條目、公園綠地、天氣與台灣假日狀態評估區域導遊情境。
 */
export function evaluateGuideContext(
  date: Date,
  env: SpatialEnvironmentData
): GuideContext {
  const isHolidayOrWeekend = isTaiwanHolidayOrWeekend(date);
  const calendarLabel = isHolidayOrWeekend ? '假日漫遊時段' : '平日街區時段';
  const hour = date.getHours();

  const cultureCount = env.culturalPois.length + env.wikiLandmarks.length;
  const parkCount = env.livingFacilities.filter(
    (p) => p.category === 'park'
  ).length;
  const transitCount = env.hotspotPois.filter(
    (p) => p.category === 'transit'
  ).length;

  let districtVibe: DistrictVibe = '在地生活圈';
  let atmosphereTone: AtmosphereTone = 'calm';

  if (env.culturalPois.length >= 2 || env.wikiLandmarks.length >= 2) {
    districtVibe = '文史古蹟區';
    atmosphereTone = 'heritage';
  } else if (env.commercialCount >= 10) {
    districtVibe = '商圈美食帶';
    atmosphereTone = 'vibrant';
  } else if (parkCount >= 2) {
    districtVibe = '公園綠意區';
    atmosphereTone = 'heritage';
  } else if (transitCount > 0) {
    districtVibe = '交通樞紐區';
    atmosphereTone = 'vibrant';
  } else if (cultureCount >= 1) {
    districtVibe = '文史古蹟區';
    atmosphereTone = 'heritage';
  }

  let walkBadge = '適合步行漫遊';
  if (env.weather?.isRaining) {
    walkBadge = '雨天室內與騎樓備案';
  } else if (hour >= 17 && hour <= 22 && env.commercialCount >= 6) {
    walkBadge = '傍晚夜間商圈散步';
  } else if (hour >= 6 && hour <= 9 && parkCount >= 1) {
    walkBadge = '早晨綠意散步推薦';
  }

  const tempStr =
    env.weather?.temperatureC !== null && env.weather?.temperatureC !== undefined
      ? `${env.weather.temperatureC}°C `
      : '';
  const weatherBrief = env.weather?.isRaining
    ? `${tempStr}有雨，建議優先安排室內場館或騎樓路線`
    : `${tempStr}氣候合宜，適合沿街慢慢探索`;

  const vibeSummary = `${calendarLabel} · ${weatherBrief}`;

  let roadAdvice = '一般市區街廓，適合沿騎樓或人行道步行參觀。';
  if (env.address.roadClass === 'alley') {
    roadAdvice = '目前位於巷弄街區，轉往鄰近主要街道可串聯更多店家與地標。';
  } else if (env.address.roadClass === 'arterial') {
    roadAdvice = '目前位於主要幹道沿線，周邊商圈與交通站點串聯便利。';
  }

  const firstCulture = env.culturalPois[0];
  const firstWiki = env.wikiLandmarks[0];
  const firstPark = env.livingFacilities.find((p) => p.category === 'park');
  const nearestTarget = firstCulture || firstWiki || firstPark || null;

  let nearestLandmarkHint: string | null = null;
  if (nearestTarget) {
    const label =
      'title' in nearestTarget ? nearestTarget.title : nearestTarget.name;
    nearestLandmarkHint = `推薦首站：${nearestTarget.distanceM}m「${label}」`;
  }

  return {
    districtVibe,
    atmosphereTone,
    walkBadge,
    vibeSummary,
    isHolidayOrWeekend,
    calendarLabel,
    roadAdvice,
    nearestLandmarkHint,
  };
}
