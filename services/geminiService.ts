import {
  DriverDecision,
  evaluateDriverDecision,
} from './driverDecisionService';
import { CommunityClusterResult } from './localCommunityService';
import { SpatialEnvironmentData } from './locationService';
import { ExploreMode, SPATIAL_CONFIG } from './spatialConfig';

export interface NarrationResult {
  script: string;
  voiceScript: string;
  decision: DriverDecision;
  referencedLandmarks: string[];
}

function getTimeSegmentLabel(date: Date): string {
  const hour = date.getHours();
  const dayNames = ['週日', '週一', '週二', '週三', '週四', '週五', '週六'];
  const dayLabel = dayNames[date.getDay()];
  const hhmm = `${String(hour).padStart(2, '0')}:${String(
    date.getMinutes()
  ).padStart(2, '0')}`;

  let period = '深夜時段';
  if (hour >= 6 && hour < 9) period = '早高峰通勤時段';
  else if (hour >= 9 && hour < 11) period = '上午商務與就醫時段';
  else if (hour >= 11 && hour < 14) period = '午間餐飲商務時段';
  else if (hour >= 14 && hour < 16) period = '下午離峰時段';
  else if (hour >= 16 && hour < 19) period = '放學與下班尖峰時段';
  else if (hour >= 19 && hour < 23) period = '晚間商圈與餐飲時段';

  return `${dayLabel} ${hhmm}（${period}）`;
}

function buildContextTags(
  date: Date,
  env: SpatialEnvironmentData,
  cluster: CommunityClusterResult,
  decision: DriverDecision
): string[] {
  const tags: string[] = [decision.calendarLabel];
  const isWeekday = !decision.isHolidayOrWeekend;
  const minutes = date.getHours() * 60 + date.getMinutes();

  const hasSchool = env.hotspotPois.some((p) => p.category === 'school');
  const hasHospital = env.hotspotPois.some((p) => p.category === 'hospital');
  const hasTransit = env.hotspotPois.some((p) => p.category === 'transit');

  if (env.weather?.isRaining) {
    tags.push('降雨叫車需求高峰（軌道出口、商場與大型社區大廳易有臨時叫車）');
  }
  if (isWeekday && hasSchool && minutes >= 435 && minutes <= 500) {
    tags.push('平日上學接送尖峰');
  }
  if (isWeekday && hasSchool && minutes >= 950 && minutes <= 1065) {
    tags.push('平日放學接送時段');
  }
  if (
    isWeekday &&
    hasHospital &&
    ((minutes >= 510 && minutes <= 720) || (minutes >= 810 && minutes <= 990))
  ) {
    tags.push('平日醫院門診看診與離院人潮');
  }
  if ((minutes >= 1260 || minutes < 120) && env.commercialCount >= 8) {
    tags.push('夜間餐飲與商圈返家需求');
  }
  if (hasTransit) {
    tags.push('軌道／轉運站短程接駁熱區');
  }
  if (cluster.totalCount >= 5 || cluster.highRiseCount >= 2) {
    tags.push('高密度住宅聚落（社區出勤叫車頻率高）');
  }

  return tags;
}

function buildSpatialSummary(
  env: SpatialEnvironmentData,
  cluster: CommunityClusterResult,
  decision: DriverDecision
): string {
  const {
    address,
    sensor,
    weather,
    commercialCount,
    wikiLandmarks,
    hotspotPois,
    livingFacilities,
  } = env;
  const nowDate = new Date(sensor.timestamp);
  const timeInfo = getTimeSegmentLabel(nowDate);
  const contextTags = buildContextTags(nowDate, env, cluster, decision);

  const commercialLevel =
    commercialCount >= 12
      ? '高活絡商圈（適合巡迴或排班）'
      : commercialCount >= 4
        ? '一般生活商業區'
        : '餐飲超商稀少（較僻靜路段）';

  const locationLine = `目前時間：${timeInfo}（${decision.calendarLabel}）。${
    weather ? `目前天氣：${weather.summary}。` : ''
  }所在位置：${address.city}${address.district} ${address.road}（道路屬性：${address.roadTypeLabel}，${decision.roadAdvice}），車速 ${sensor.filteredSpeedKmh} km/h，商業活絡度：450m 內餐飲與超商共 ${commercialCount} 處（${commercialLevel}）。`;

  const decisionLine = `【系統決策評估】熱度 ${decision.heatScore} 分｜${decision.actionLabel}｜客群類型：${decision.tripProfile}${
    decision.moveSuggestion ? `｜移動建議：${decision.moveSuggestion}` : ''
  }`;

  const clusterHeader = `【${cluster.radiusM}m 內社區聚落統計：共 ${cluster.totalCount} 處社區，其中 ${cluster.highRiseCount} 處為 12 層以上高樓社區】`;
  const communityLines =
    cluster.communities.length > 0
      ? cluster.communities
          .slice(0, 5)
          .map((c) => {
            const dirTag = c.relativeDirection ? `${c.relativeDirection} ` : '';
            const sourceTag = c.source === 'gov_lvr' ? '政府實價登錄' : 'OSM建築';
            const floorText = c.floors ? `${c.floors} 層` : '樓層未知';
            const yearText =
              c.builtYear !== null ? `，屋齡約 ${c.ageYears} 年` : '';
            return `- ${dirTag}${c.distanceM}m：${c.name}（${sourceTag}，${floorText}${yearText}）`;
          })
          .join('\n')
      : `（${cluster.radiusM}m 內無建案或大型社區紀錄）`;

  const hotspotLines =
    hotspotPois.length > 0
      ? hotspotPois
          .slice(0, 8)
          .map((p) => {
            const dir = p.relativeDirection ? `${p.relativeDirection} ` : '';
            return `- [${p.category}] ${dir}${p.distanceM}m：${p.name}`;
          })
          .join('\n')
      : '（450m 內無醫院/軌道站點/學校/商場紀錄）';

  const wikiLines =
    wikiLandmarks.length > 0
      ? wikiLandmarks
          .slice(0, 4)
          .map((w) => {
            const dir = w.relativeDirection ? `${w.relativeDirection} ` : '';
            return `- ${dir}${w.distanceM}m：${w.title}`;
          })
          .join('\n')
      : '（450m 內無大型地標）';

  const supplyLines =
    livingFacilities.length > 0
      ? livingFacilities
          .slice(0, 6)
          .map((f) => {
            const dir = f.relativeDirection ? `${f.relativeDirection} ` : '';
            return `- [${f.category}] ${dir}${f.distanceM}m：${f.name}`;
          })
          .join('\n')
      : '（450m 內無公園/加油站/超商紀錄）';

  const tagsLine = `【系統判別即時情境】\n${contextTags
    .map((t) => `- ${t}`)
    .join('\n')}`;

  return [
    locationLine,
    decisionLine,
    tagsLine,
    `${clusterHeader}\n${communityLines}`,
    `【450m 內載客熱點（醫院/軌道站點/學校/商場）】\n${hotspotLines}`,
    `【450m 內區域大型地標】\n${wikiLines}`,
    `【450m 內司機補給點（公園/加油站/超商）】\n${supplyLines}`,
  ].join('\n\n');
}

function buildDynamicPrompt(
  env: SpatialEnvironmentData,
  cluster: CommunityClusterResult,
  decision: DriverDecision
): string {
  const spatialSummary = buildSpatialSummary(env, cluster, decision);

  // 高速移動覆寫（濾波後時速 > 30 km/h）
  if (env.sensor.isHighSpeed) {
    return `你是計程車駕駛專用的極簡語音情報雷達。目前車速 ${env.sensor.filteredSpeedKmh} km/h，請產生「40 字以內」快閃播報：
- 直接報出：目前行政區路名 + 決策動作 + 450m 內最顯著的載客地標與相對方位。
- 嚴禁文史故事、客套話、敬語、Emoji 或括號。

${spatialSummary}`;
  }

  // 視聽分流：單次請求同時產出「語音快報 (VOICE)」與「螢幕條列詳報 (SCREEN)」
  return `你是台灣計程車駕駛專用的即時決策情報雷達。請根據以下空間資料、系統決策評估、道路屬性與即時情境，以台灣繁體中文輸出兩段內容：

請嚴格遵守輸出格式（務必包含 VOICE: 與 SCREEN: 兩段標記）：

VOICE:
（50 至 65 字，適合 10 至 12 秒語音快報：直接唸出「建議動作與道路動線」＋「核心熱點與相對方位」＋「時段客群預期（短程高週轉或中長程）」。不唸補給點與多棟社區明細，嚴禁客套話與敬語。）

SCREEN:
（85 至 130 字，每項一行，開頭固定使用「• 」，無該項資料則直接略過該行，所有點位務必附帶相對方位與距離）：
• 路段熱點：道路屬性（幹道或巷弄動線建議）、商業活絡度與 450m 內核心 1 至 2 個叫車熱點（含方位與距離）。
• 周邊社區：若【社區聚落統計】有列出社區，務必點出聚落數量（共幾處）與 1 至 2 個社區／大樓具體名稱（含相對方位、距離與樓層數，樓層未知則僅報名稱與距離；僅在完全無紀錄時才略過）。
• 時段客群：結合目前時間、假日／平日模式、降雨與客群類型（短程高週轉或中長程），說明此刻主要叫車族群與建議方向。
• 補給點：450m 內最近的公園、超商或加油站（含相對方位與距離，最多 2 處）。

嚴格要求：
1. 只講重點，嚴禁任何客套話、敬語或文史故事。
2. 嚴禁捏造房價、即時塞車狀況、施工或宣稱某路段可合法臨停／無紅黃線。
3. 禁止 Markdown 粗體（**）或 Emoji。

${spatialSummary}`;
}

function parseDualChannelOutput(
  rawText: string,
  decision: DriverDecision
): { voiceScript: string; screenScript: string } {
  const cleaned = rawText.replace(/[*#`>_]/g, '').trim();
  const voiceMatch = cleaned.match(/VOICE:\s*([\s\S]*?)(?=\n*SCREEN:|$)/i);
  const screenMatch = cleaned.match(/SCREEN:\s*([\s\S]*)$/i);

  const rawScreen = (screenMatch?.[1] ?? cleaned)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/^VOICE:/i.test(line))
    .join('\n');

  const rawVoice = (voiceMatch?.[1] ?? '')
    .replace(/\r?\n+/g, ' ')
    .trim();

  const fallbackVoice =
    rawScreen
      .split(/\r?\n/)
      .slice(0, 2)
      .map((l) => l.replace(/^[•\-]\s*/, ''))
      .join('。') || `${decision.actionLabel}。${decision.roadAdvice}`;

  return {
    voiceScript: rawVoice || fallbackVoice,
    screenScript: rawScreen,
  };
}

/**
 * 呼叫 Gemini Flash 模型產生計程車司機決策導覽（含螢幕詳報與語音快報雙軌輸出）。
 */
export async function generateNarrationScript(
  _mode: ExploreMode,
  env: SpatialEnvironmentData,
  cluster: CommunityClusterResult
): Promise<NarrationResult> {
  const apiKey = process.env.EXPO_PUBLIC_GEMINI_API_KEY;
  if (!apiKey || apiKey === 'your_gemini_api_key_here') {
    throw new Error(
      '尚未設定 EXPO_PUBLIC_GEMINI_API_KEY，請於 .env 檔案填入有效的 Gemini API Key。'
    );
  }

  const nowDate = new Date(env.sensor.timestamp);
  const decision = evaluateDriverDecision(nowDate, env, cluster);
  const prompt = buildDynamicPrompt(env, cluster, decision);
  const models = SPATIAL_CONFIG.GEMINI_FALLBACK_MODELS;
  let json: {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  } | null = null;
  let lastError = '';

  for (const modelName of models) {
    const endpoint = `${SPATIAL_CONFIG.GEMINI_API_BASE_URL}/${modelName}:generateContent?key=${encodeURIComponent(
      apiKey
    )}`;

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.4,
          maxOutputTokens: env.sensor.isHighSpeed ? 140 : 480,
        },
      }),
    });

    if (res.ok) {
      json = await res.json();
      break;
    }

    const errText = await res.text().catch(() => '');
    lastError = `Gemini API 請求失敗 (${modelName}, HTTP ${res.status}): ${errText}`;

    // 若模型已下線或新帳號不支援 (404)，自動嘗試下一個備援模型
    if (res.status !== 404) {
      throw new Error(lastError);
    }
  }

  if (!json) {
    throw new Error(lastError || 'Gemini API 所有備援模型皆無法使用。');
  }

  const rawText: string =
    json?.candidates?.[0]?.content?.parts?.[0]?.text ?? '';

  if (!rawText.trim()) {
    throw new Error('Gemini API 未回傳有效情報文字。');
  }

  const { voiceScript, screenScript } = env.sensor.isHighSpeed
    ? {
        voiceScript: rawText.replace(/[*#`>_]/g, '').replace(/\s+/g, ' ').trim(),
        screenScript: rawText.replace(/[*#`>_]/g, '').replace(/\s+/g, ' ').trim(),
      }
    : parseDualChannelOutput(rawText, decision);

  const candidateNames = [
    ...cluster.communities.slice(0, 3).map((c) => c.name),
    ...env.hotspotPois.slice(0, 3).map((p) => p.name),
    ...env.wikiLandmarks.slice(0, 3).map((w) => w.title),
  ];
  const referencedLandmarks = candidateNames.filter(
    (name) => name && screenScript.includes(name)
  );
  if (referencedLandmarks.length === 0 && candidateNames.length > 0) {
    referencedLandmarks.push(candidateNames[0]);
  }

  return {
    script: screenScript,
    voiceScript,
    decision,
    referencedLandmarks,
  };
}
