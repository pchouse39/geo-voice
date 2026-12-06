import { MatchedCommunity } from './localCommunityService';
import { SpatialEnvironmentData } from './locationService';
import { MemoryContext } from './memoryService';
import { ExploreMode, SPATIAL_CONFIG } from './spatialConfig';

export interface NarrationResult {
  script: string;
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

function buildSpatialSummary(
  env: SpatialEnvironmentData,
  communities: MatchedCommunity[]
): string {
  const { address, sensor, wikiLandmarks, hotspotPois, livingFacilities } = env;
  const timeInfo = getTimeSegmentLabel(new Date(sensor.timestamp));

  const locationLine = `目前時間：${timeInfo}。所在位置：${address.city}${address.district} ${address.road}（鄰近：${address.suburb || '無特定里別'}），車速約 ${sensor.filteredSpeedKmh} km/h，搜尋模式：周圍 250m 社區 + 450m 載客情報（${
    sensor.headingDeg !== null ? `車頭方位 ${sensor.headingDeg}°` : '無羅盤方位'
  }）。`;

  const communityLines =
    communities.length > 0
      ? communities
          .slice(0, 5)
          .map((c) => {
            const sourceTag = c.source === 'gov_lvr' ? '政府實價登錄' : 'OSM建築';
            const floorText = c.floors ? `${c.floors} 層` : '樓層未知';
            const yearText =
              c.builtYear !== null
                ? `完工 ${c.builtYear} 年（屋齡約 ${c.ageYears} 年）`
                : '完工年份未知';
            return `- ${c.name}（${sourceTag}，距離 ${c.distanceM}m，${floorText}，${yearText}）`;
          })
          .join('\n')
      : '（250m 內無建案或大型社區紀錄）';

  const hotspotLines =
    hotspotPois.length > 0
      ? hotspotPois
          .slice(0, 8)
          .map((p) => `- [${p.category}] ${p.name}（距離 ${p.distanceM}m）`)
          .join('\n')
      : '（450m 內無醫院/車站/學校/商場紀錄）';

  const wikiLines =
    wikiLandmarks.length > 0
      ? wikiLandmarks
          .slice(0, 5)
          .map((w) => `- ${w.title}（距離 ${w.distanceM}m）`)
          .join('\n')
      : '（450m 內無維基百科大型地標）';

  const supplyLines =
    livingFacilities.length > 0
      ? livingFacilities
          .slice(0, 6)
          .map((f) => `- [${f.category}] ${f.name}（距離 ${f.distanceM}m）`)
          .join('\n')
      : '（450m 內無公園/加油站/超商紀錄）';

  return [
    locationLine,
    `【250m 內社區與大樓（評估住戶規模）】\n${communityLines}`,
    `【450m 內載客熱點（醫院/車站/學校/商場）】\n${hotspotLines}`,
    `【450m 內區域大型地標】\n${wikiLines}`,
    `【450m 內司機補給點（公園/加油站/超商）】\n${supplyLines}`,
  ].join('\n\n');
}

function buildDynamicPrompt(
  _mode: ExploreMode,
  env: SpatialEnvironmentData,
  communities: MatchedCommunity[],
  memory: MemoryContext
): string {
  const spatialSummary = buildSpatialSummary(env, communities);
  const spokenList =
    memory.spokenLandmarks.length > 0
      ? memory.spokenLandmarks.join('、')
      : '無';

  // 高速移動覆寫（濾波後時速 > 30 km/h）
  if (env.sensor.isHighSpeed) {
    return `你是計程車駕駛專用的極簡語音情報雷達。目前車速 ${env.sensor.filteredSpeedKmh} km/h，請產生「40 字以內」快閃播報：
- 直接報出：目前行政區路名 + 周圍最顯著的載客地標（車站／醫院／商場／大型社區）或主要商圈方向。
- 嚴禁文史故事、客套話、敬語、條列符號、Emoji 或括號。

${spatialSummary}`;
  }

  // 單鍵融合式 3 層情報接力（整合載客熱點 + 社區住戶 + 補給據點）
  let layerInstruction = '';
  if (memory.storyLayer === 1) {
    layerInstruction =
      '【情報第 1 層（人流熱點＋代表社區）】：先點出所在路段屬性與 450m 內最核心 1 至 2 個叫車熱點（醫院、學校、車站、商場），接著帶出周圍 250m 內距離最近或樓層最高的 1 至 2 個社區（名稱、樓層數與屋齡，無社區紀錄時直接將篇幅配給人流熱點）。';
  } else if (memory.storyLayer === 2) {
    layerInstruction = `【情報第 2 層（時段客群與動線預判）】：完全避開已報過的「${spokenList}」，結合「目前時間」與周邊社區／生活圈型態，推估此刻主要叫車族群（通勤、就醫、接送或商圈客群）與建議巡迴幹道方向。`;
  } else {
    layerInstruction = `【情報第 3 層以上（補給與待命點）】：完全避開已報過的「${spokenList}」，直接提供 450m 內司機補給與生活節點（公園公廁、超商、加油站、賣場）及街區環境特徵。`;
  }

  return `你是資深台灣在地計程車司機的融合式語音情報雷達。請根據以下即時空間資料與目前時間，以台灣繁體中文輸出 90 至 120 字的實戰情報逐字稿。
${layerInstruction}

嚴格要求：
1. 禁止提及任何歷史典故、文史故事、廟宇傳說或觀光介紹。
2. 嚴禁捏造房價數字、即時塞車狀況、臨時施工或宣稱某路段可合法臨停／無紅黃線。
3. 開門見山直接講重點，嚴禁「您好」、「歡迎」、「祝您生意興隆」等客套話與敬語。
4. 禁止 Markdown 符號、條列編號、Emoji 或括號，適合 zh-TW TTS 直接朗讀。

${spatialSummary}`;
}

/**
 * 呼叫 Gemini Flash 模型產生計程車司機語音情報逐字稿。
 */
export async function generateNarrationScript(
  mode: ExploreMode,
  env: SpatialEnvironmentData,
  communities: MatchedCommunity[],
  memory: MemoryContext
): Promise<NarrationResult> {
  const apiKey = process.env.EXPO_PUBLIC_GEMINI_API_KEY;
  if (!apiKey || apiKey === 'your_gemini_api_key_here') {
    throw new Error(
      '尚未設定 EXPO_PUBLIC_GEMINI_API_KEY，請於 .env 檔案填入有效的 Gemini API Key。'
    );
  }

  const prompt = buildDynamicPrompt(mode, env, communities, memory);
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
          temperature: 0.45,
          maxOutputTokens: env.sensor.isHighSpeed ? 120 : 320,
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

  const script = rawText
    .replace(/[*#`>_]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!script) {
    throw new Error('Gemini API 未回傳有效情報文字。');
  }

  // 記錄本次主要提及的地標／建案，供下次情報接力防重複使用
  const candidateNames = [
    ...communities.slice(0, 3).map((c) => c.name),
    ...env.hotspotPois.slice(0, 3).map((p) => p.name),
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
    referencedLandmarks,
  };
}
