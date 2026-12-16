import { evaluateGuideContext, GuideContext } from './guideContextService';
import { SpatialEnvironmentData } from './locationService';
import { SPATIAL_CONFIG } from './spatialConfig';

export interface NarrationResult {
  script: string;
  guideContext: GuideContext;
  referencedLandmarks: string[];
}

function getTimeSegmentLabel(date: Date): string {
  const hour = date.getHours();
  const dayNames = ['週日', '週一', '週二', '週三', '週四', '週五', '週六'];
  const dayLabel = dayNames[date.getDay()];
  const hhmm = `${String(hour).padStart(2, '0')}:${String(
    date.getMinutes()
  ).padStart(2, '0')}`;

  let period = '夜晚時段';
  if (hour >= 5 && hour < 9) period = '清晨時段';
  else if (hour >= 9 && hour < 12) period = '上午時段';
  else if (hour >= 12 && hour < 14) period = '午間時段';
  else if (hour >= 14 && hour < 17) period = '午後時段';
  else if (hour >= 17 && hour < 21) period = '傍晚與夜市時段';

  return `${dayLabel} ${hhmm}（${period}）`;
}

function buildSpatialSummary(
  env: SpatialEnvironmentData,
  guideContext: GuideContext,
  recentLandmarks: string[]
): string {
  const {
    address,
    sensor,
    weather,
    commercialCount,
    wikiLandmarks,
    culturalPois,
    hotspotPois,
    livingFacilities,
  } = env;
  const nowDate = new Date(sensor.timestamp);
  const timeInfo = getTimeSegmentLabel(nowDate);

  const locationLine = `目前時間：${timeInfo}（${guideContext.calendarLabel}）。${
    weather ? `目前天氣：${weather.summary}。` : ''
  }所在位置：${address.city}${address.district} ${address.road}（${address.suburb ? `鄰近 ${address.suburb}，` : ''}${address.roadTypeLabel}，${guideContext.roadAdvice}），周邊 450m 餐飲與店家約 ${commercialCount} 處。`;

  const vibeLine = `【區域導覽定調】街區氛圍：${guideContext.districtVibe}｜漫遊建議：${guideContext.walkBadge}${
    guideContext.nearestLandmarkHint
      ? `｜${guideContext.nearestLandmarkHint}`
      : ''
  }`;

  const avoidLine =
    recentLandmarks.length > 0
      ? `【防重複提示】剛才已介紹「${recentLandmarks.join('、')}」，若周圍還有其他未講過的地標或景點，請優先介紹新對象。`
      : '';

  const cultureLines =
    culturalPois.length > 0
      ? culturalPois
          .slice(0, 6)
          .map((c) => `- ${c.distanceM}m：${c.name}`)
          .join('\n')
      : '（450m 內無 OSM 標註古蹟/廟宇/景點）';

  const wikiLines =
    wikiLandmarks.length > 0
      ? wikiLandmarks
          .slice(0, 4)
          .map((w) => {
            const extractText = w.summary ? `\n  史料摘要：${w.summary}` : '';
            return `- ${w.distanceM}m：${w.title}${extractText}`;
          })
          .join('\n')
      : '（450m 內無中文維基百科地標條目）';

  const transitAndSupply = [...hotspotPois, ...livingFacilities].filter(
    (p, idx, arr) => arr.findIndex((x) => x.name === p.name) === idx
  );
  const supplyLines =
    transitAndSupply.length > 0
      ? transitAndSupply
          .slice(0, 8)
          .map((f) => `- [${f.category}] ${f.distanceM}m：${f.name}`)
          .join('\n')
      : '（450m 內無交通站點/公園/超商紀錄）';

  return [
    locationLine,
    vibeLine,
    avoidLine,
    `【450m 內觀光古蹟、廟宇與景點】\n${cultureLines}`,
    `【450m 內維基百科地標與真實摘要】\n${wikiLines}`,
    `【450m 內交通接駁、公園、市場與超商補給】\n${supplyLines}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

function buildGuidePrompt(
  env: SpatialEnvironmentData,
  guideContext: GuideContext,
  recentLandmarks: string[]
): string {
  const spatialSummary = buildSpatialSummary(
    env,
    guideContext,
    recentLandmarks
  );

  return `你是一位親切專業的台灣在地區域導遊。請根據以下即時空間資料、維基百科史料摘要與天候時段，以台灣繁體中文輸出結構化導覽重點。

請嚴格遵守格式（共 4 行，每行開頭固定使用「• 」，所有點位僅附帶距離，不需方位描述，總長 110 至 150 字）：
• 區域亮點：所在街道特色與 450m 內最值得參觀的地標、古蹟、廟宇、公園或自然景觀（含距離）。
• 在地故事：僅依據上方「維基百科史料摘要」或真實地理脈絡說明歷史背景或街區演變（嚴禁編造未出現的年代、典故或店名；若無史料摘要則改述街區特色）。
• 漫遊建議：結合目前時間、假日／平日與天氣降雨狀態，建議周邊公園、市場商圈或室內／騎樓散步方向。
• 交通與補給：最近的捷運／台鐵／公車站與超商、加油站、醫院或公廁位置（含距離，最多 2 處，無資料則略過）。

嚴格要求：
1. 直接切入重點，嚴禁客套話、敬語、Markdown 粗體（**）或 Emoji。

${spatialSummary}`;
}

/**
 * 呼叫 Gemini Flash 模型產生區域導遊條列式導覽內容。
 */
export async function generateNarrationScript(
  env: SpatialEnvironmentData,
  recentLandmarks: string[] = []
): Promise<NarrationResult> {
  const apiKey = process.env.EXPO_PUBLIC_GEMINI_API_KEY;
  if (!apiKey || apiKey === 'your_gemini_api_key_here') {
    throw new Error(
      '尚未設定 EXPO_PUBLIC_GEMINI_API_KEY，請於 .env 檔案填入有效的 Gemini API Key。'
    );
  }

  const nowDate = new Date(env.sensor.timestamp);
  const guideContext = evaluateGuideContext(nowDate, env);
  const prompt = buildGuidePrompt(env, guideContext, recentLandmarks);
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
          maxOutputTokens: 420,
        },
      }),
    });

    if (res.ok) {
      json = await res.json();
      break;
    }

    const errText = await res.text().catch(() => '');
    lastError = `Gemini API 請求失敗 (${modelName}, HTTP ${res.status}): ${errText}`;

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
    throw new Error('Gemini API 未回傳有效導覽文字。');
  }

  const script = rawText
    .replace(/[*#`>_]/g, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n');

  const candidateNames = [
    ...env.culturalPois.slice(0, 3).map((c) => c.name),
    ...env.wikiLandmarks.slice(0, 3).map((w) => w.title),
  ];
  const referencedLandmarks = candidateNames.filter(
    (name) => name && script.includes(name)
  );
  if (referencedLandmarks.length === 0 && candidateNames.length > 0) {
    referencedLandmarks.push(candidateNames[0]);
  }

  return {
    script,
    guideContext,
    referencedLandmarks,
  };
}
