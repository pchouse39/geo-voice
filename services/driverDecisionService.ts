import { CommunityClusterResult } from './localCommunityService';
import { SpatialEnvironmentData } from './locationService';

export type DriverAction = 'stay' | 'cruise' | 'leave';

export interface DriverDecision {
  heatScore: number;
  action: DriverAction;
  actionLabel: string;
  tripProfile: string;
  isHolidayOrWeekend: boolean;
  calendarLabel: string;
  roadAdvice: string;
  moveSuggestion: string | null;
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
 * 依據空間設施密度、社區聚落、天氣、道路等級與台灣假日／時段計算駕駛決策建議。
 */
export function evaluateDriverDecision(
  date: Date,
  env: SpatialEnvironmentData,
  cluster: CommunityClusterResult
): DriverDecision {
  const isHolidayOrWeekend = isTaiwanHolidayOrWeekend(date);
  const calendarLabel = isHolidayOrWeekend
    ? '國定假日／週末模式（商圈與車站為主）'
    : '平日通勤模式';

  const hour = date.getHours();
  const minutes = hour * 60 + date.getMinutes();

  const transitCount = env.hotspotPois.filter(
    (p) => p.category === 'transit'
  ).length;
  const hospitalCount = env.hotspotPois.filter(
    (p) => p.category === 'hospital'
  ).length;
  const schoolCount = env.hotspotPois.filter(
    (p) => p.category === 'school'
  ).length;
  const marketCount = env.hotspotPois.filter(
    (p) => p.category === 'market'
  ).length;

  let score = 20;

  // 商業活絡度權重（最高 +25）
  score += Math.min(env.commercialCount * 2, 25);

  // 社區聚落與高樓加權（最高 +20）
  score += Math.min(cluster.totalCount * 3 + cluster.highRiseCount * 4, 20);

  // 核心載客設施加權
  if (transitCount > 0) score += 20;
  if (hospitalCount > 0) {
    const clinicHours =
      !isHolidayOrWeekend &&
      ((minutes >= 510 && minutes <= 720) ||
        (minutes >= 810 && minutes <= 990));
    score += clinicHours ? 20 : 10;
  }
  if (schoolCount > 0 && !isHolidayOrWeekend) {
    const schoolRush =
      (minutes >= 435 && minutes <= 500) ||
      (minutes >= 950 && minutes <= 1065);
    score += schoolRush ? 16 : 6;
  }
  if (marketCount > 0) score += Math.min(marketCount * 3, 10);

  // 即時降雨與尖峰時段加成
  if (env.weather?.isRaining) score += 18;
  if (
    (!isHolidayOrWeekend &&
      ((minutes >= 420 && minutes <= 540) ||
        (minutes >= 1020 && minutes <= 1140))) ||
    (isHolidayOrWeekend && hour >= 11 && hour <= 21)
  ) {
    score += 10;
  }
  if (hour >= 1 && hour < 5 && env.commercialCount < 5) {
    score -= 15;
  }

  const heatScore = Math.max(5, Math.min(99, Math.round(score)));

  let action: DriverAction = 'cruise';
  let actionLabel = '建議順向巡迴';
  if (heatScore >= 65) {
    action = 'stay';
    actionLabel = '建議駐點／慢速巡迴';
  } else if (heatScore < 35) {
    action = 'leave';
    actionLabel = '建議空車駛離';
  }

  // 客群里程與週轉屬性判別
  let tripProfile = '住商混合客群';
  if (transitCount > 0 || marketCount >= 3) {
    tripProfile = '短程高週轉為主（軌道／賣場接駁）';
  } else if (
    hospitalCount > 0 ||
    (cluster.highRiseCount >= 2 && !isHolidayOrWeekend && hour >= 7 && hour <= 9)
  ) {
    tripProfile = '中長程通勤／就醫為主';
  }

  // 道路等級動線建議
  let roadAdvice = '一般市區道路，留意路口停等招手客。';
  if (env.address.roadClass === 'alley') {
    roadAdvice = '目前位於住宅巷弄，建議轉往主要幹道出口較易攔車。';
  } else if (env.address.roadClass === 'arterial') {
    roadAdvice = '目前位於主要幹道，適合順向巡迴與承接轉乘需求。';
  }

  // 若建議空車駛離，提供最近熱點移動指引
  let moveSuggestion: string | null = null;
  if (action === 'leave') {
    const target =
      env.hotspotPois[0] ||
      cluster.communities[0] ||
      env.livingFacilities[0] ||
      null;
    if (target) {
      const dir =
        'relativeDirection' in target && target.relativeDirection
          ? `${target.relativeDirection} `
          : '';
      moveSuggestion = `建議往${dir}${target.distanceM}m 的「${target.name}」方向移動`;
    } else {
      moveSuggestion = '周邊設施稀疏，建議往鄰近主要幹道或商圈移動';
    }
  }

  return {
    heatScore,
    action,
    actionLabel,
    tripProfile,
    isHolidayOrWeekend,
    calendarLabel,
    roadAdvice,
    moveSuggestion,
  };
}
