import { categoryLabel, formatDistance } from "./geo.js";
import { buildPlaceDisplayText, formatAddressDisplay } from "./place_display.js";
import type { GuideSummary, PlaceRecord, TownshipRecord } from "./types.js";

// 台灣 2026–2027 國定假日（YYYY-MM-DD），免連網離線判別假日模式
const TAIWAN_HOLIDAYS = new Set<string>([
  "2026-01-01", "2026-02-16", "2026-02-17", "2026-02-18", "2026-02-19", "2026-02-20",
  "2026-02-28", "2026-04-03", "2026-04-04", "2026-04-05", "2026-04-06", "2026-05-01",
  "2026-06-19", "2026-09-25", "2026-10-10",
  "2027-01-01", "2027-02-05", "2027-02-06", "2027-02-07", "2027-02-08", "2027-02-09",
  "2027-02-28", "2027-04-04", "2027-04-05", "2027-05-01", "2027-06-09", "2027-09-15",
  "2027-10-10",
]);

export function isTaiwanHolidayOrWeekend(date: Date): boolean {
  const day = date.getDay();
  if (day === 0 || day === 6) return true;
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  return TAIWAN_HOLIDAYS.has(`${yyyy}-${mm}-${dd}`);
}

/**
 * 純本地規則導覽引擎（不呼叫 Gemini / 雲端 API，依手機 SQLite 實測結果即時產生 4 點導覽與口語腳本）。
 */
export function buildOfflineGuide(params: {
  township: TownshipRecord | null;
  places: PlaceRecord[];
  radiusM: number;
  date?: Date;
}): GuideSummary {
  const now = params.date ?? new Date();
  const isHoliday = isTaiwanHolidayOrWeekend(now);
  const calendarLabel = isHoliday ? "假日漫遊時段" : "平日街區時段";
  const hour = now.getHours();

  const cultures = params.places.filter((p) => p.category === "culture");
  const parks = params.places.filter((p) => p.category === "park");
  const markets = params.places.filter((p) => p.category === "market");
  const transits = params.places.filter((p) => p.category === "transit");
  const supplies = params.places.filter((p) =>
    ["convenience", "market", "fuel", "hospital", "transit"].includes(p.category)
  );

  let districtVibe = "在地生活圈";
  let atmosphereTone: GuideSummary["atmosphereTone"] = "calm";
  if (cultures.length >= 2) {
    districtVibe = "文史古蹟區";
    atmosphereTone = "heritage";
  } else if (markets.length >= 2) {
    districtVibe = "商圈市集帶";
    atmosphereTone = "vibrant";
  } else if (parks.length >= 2) {
    districtVibe = "公園綠意區";
    atmosphereTone = "heritage";
  } else if (transits.length >= 1) {
    districtVibe = "交通樞紐區";
    atmosphereTone = "vibrant";
  } else if (cultures.length === 1) {
    districtVibe = "文史散步點";
    atmosphereTone = "heritage";
  }

  let walkBadge = "適合步行探索";
  if (hour >= 17 && hour <= 22 && markets.length + supplies.length >= 3) {
    walkBadge = "傍晚夜間散步推薦";
  } else if (hour >= 5 && hour <= 9 && parks.length >= 1) {
    walkBadge = "清晨公園散步推薦";
  } else if (isHoliday) {
    walkBadge = "假日輕鬆慢旅";
  }

  const nearestCulture = cultures[0] ?? parks[0] ?? null;
  const nearestSupply = supplies[0] ?? null;
  const baseArea = params.township
    ? `${params.township.city} ${params.township.district}`
    : "目前所在區域";
  const labelFor = (p: PlaceRecord) => buildPlaceDisplayText(p).title;

  const anchorPlace = nearestCulture ?? params.places[0] ?? null;
  const areaLabel = anchorPlace ? `${baseArea} · ${labelFor(anchorPlace)}周邊` : baseArea;

  const topCulturesText =
    cultures.length > 0
      ? cultures
          .slice(0, 3)
          .map((c) => `${labelFor(c)}（${formatDistance(c.distanceM ?? 0)}）`)
          .join("、")
      : `半徑 ${formatDistance(params.radiusM)} 內無標註古蹟或廟宇，建議放寬搜尋半徑或檢視公園綠地。`;

  const nearestCultureAddr = nearestCulture?.address ? formatAddressDisplay(nearestCulture.address) : "";
  const highlightDetail = nearestCulture
    ? nearestCulture.summary ||
      `${labelFor(nearestCulture)}屬於${categoryLabel(nearestCulture.category)}，距離約 ${formatDistance(nearestCulture.distanceM ?? 0)}${nearestCultureAddr ? `（${nearestCultureAddr}）` : ""}。`
    : `目前手機資料庫收錄附近共 ${params.places.length} 處生活補給與公共設施。`;

  const parkOrMarket = parks[0] ?? markets[0] ?? null;
  const walkAdvice = parkOrMarket
    ? `${calendarLabel}（${walkBadge}），可串聯 ${labelFor(parkOrMarket)}（${formatDistance(parkOrMarket.distanceM ?? 0)}）安排輕鬆步行路線。`
    : `${calendarLabel}（${walkBadge}），周邊街區適合依個人步調自由探索。`;

  const supplyList: string[] = [];
  if (transits[0]) {
    supplyList.push(`${labelFor(transits[0])}（${formatDistance(transits[0].distanceM ?? 0)}）`);
  }
  const convenience = params.places.find((p) => p.category === "convenience");
  if (convenience) {
    supplyList.push(`${labelFor(convenience)}（${formatDistance(convenience.distanceM ?? 0)}）`);
  } else if (nearestSupply && nearestSupply !== transits[0]) {
    supplyList.push(`${labelFor(nearestSupply)}（${formatDistance(nearestSupply.distanceM ?? 0)}）`);
  }
  const supplyText =
    supplyList.length > 0
      ? supplyList.join("、")
      : `半徑 ${formatDistance(params.radiusM)} 內無鄰近站點或補給紀錄。`;

  const bullets = [
    `區域亮點：${topCulturesText}`,
    `在地簡述：${highlightDetail}`,
    `漫遊建議：${walkAdvice}`,
    `交通補給：${supplyText}`,
  ];

  const ttsParts = [`目前位於${baseArea}，屬於${districtVibe}。`];
  if (nearestCulture) {
    ttsParts.push(
      `最近亮點為${labelFor(nearestCulture)}，距離約 ${formatDistance(nearestCulture.distanceM ?? 0)}。`
    );
  }
  if (supplyList[0]) {
    ttsParts.push(`鄰近補給或車站為${supplyList[0]}。`);
  }

  return {
    areaLabel,
    districtVibe,
    atmosphereTone,
    walkBadge,
    calendarLabel,
    bullets,
    ttsScript: ttsParts.join(""),
    nearestCulture,
    nearestSupply,
  };
}
