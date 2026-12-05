import { MatchedCommunity } from './localCommunityService';
import { SpatialEnvironmentData } from './locationService';
import { MemoryContext } from './memoryService';
import { ExploreMode, SPATIAL_CONFIG } from './spatialConfig';

export interface NarrationResult {
  script: string;
  referencedLandmarks: string[];
}

function buildSpatialSummary(
  env: SpatialEnvironmentData,
  communities: MatchedCommunity[]
): string {
  const { address, sensor, wikiLandmarks, culturalPois, livingFacilities } =
    env;

  const locationLine = `所在位置：${address.city}${address.district} ${address.road}（鄰近：${address.suburb || '無特定里別'}），移動時速約 ${sensor.filteredSpeedKmh} km/h，視線鎖定狀態：${
    sensor.canUseDirectionalLock
      ? `已啟用（方位角 ${sensor.headingDeg}°，±40° 視線優先）`
      : '已降級為全向最近距離排序'
  }。`;

  const communityLines =
    communities.length > 0
      ? communities
          .slice(0, 5)
          .map((c) => {
            const sourceTag = c.source === 'gov_lvr' ? '政府實價登錄' : 'OSM建築';
            const sightTag = c.isInSight ? '【正前方±40°】' : '';
            const floorText = c.floors ? `${c.floors} 層` : '樓層未知';
            const yearText =
              c.builtYear !== null
                ? `完工 ${c.builtYear} 年（屋齡約 ${c.ageYears} 年）`
                : '完工年份未知';
            return `- ${sightTag}${c.name}（${sourceTag}，距離 ${c.distanceM}m，${floorText}，${yearText}）`;
          })
          .join('\n')
      : '（250m 內無建案或大型建築紀錄）';

  const wikiLines =
    wikiLandmarks.length > 0
      ? wikiLandmarks
          .slice(0, 6)
          .map(
            (w) =>
              `- ${w.isInSight ? '【正前方】' : ''}${w.title}（距離 ${w.distanceM}m）`
          )
          .join('\n')
      : '（450m 內無維基百科條目）';

  const cultureLines =
    culturalPois.length > 0
      ? culturalPois
          .slice(0, 5)
          .map((p) => `- ${p.name}（距離 ${p.distanceM}m）`)
          .join('\n')
      : '（450m 內無 OSM 文史地標）';

  const facilityLines =
    livingFacilities.length > 0
      ? livingFacilities
          .slice(0, 8)
          .map((f) => `- [${f.category}] ${f.name}（距離 ${f.distanceM}m）`)
          .join('\n')
      : '（450m 內無公園/學校/圖書館/超市紀錄）';

  return [
    locationLine,
    `【250m 內社區與建築】\n${communityLines}`,
    `【450m 內維基百科地標】\n${wikiLines}`,
    `【450m 內 OSM 文史景點】\n${cultureLines}`,
    `【450m 內生活機能（公園/學校/圖書館/超市）】\n${facilityLines}`,
  ].join('\n\n');
}

function buildDynamicPrompt(
  mode: ExploreMode,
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
    return `你是一位正在陪同使用者快速移動（車速 ${env.sensor.filteredSpeedKmh} km/h）的台灣在地語音導覽員。
請根據以下真實定位與圖資，產生一段「45 字以內」的極簡快閃語音播報：
- 只能播報：所在行政區與路名 + 眼前最顯著的地標或重劃區／生活圈特色。
- 禁止使用任何條列符號、Emoji 或括號，直接輸出適合台灣國語（zh-TW）TTS 朗讀的自然口語。

${spatialSummary}`;
  }

  // 模式 A：文史景點（3 層故事接力）
  if (mode === 'culture') {
    let layerInstruction = '';
    if (memory.storyLayer === 1) {
      layerInstruction =
        '【故事接力第 1 層】：請介紹「區域地理概況 + 最具代表性的 1 至 2 個景點故事」。';
    } else if (memory.storyLayer === 2) {
      layerInstruction = `【故事接力第 2 層】：使用者剛才已經聽過「${spokenList}」，請務必完全避開這些已講過的主題！改為分享「在地歷史冷知識、地名由來或自然地形／水文演變」。`;
    } else {
      layerInstruction = `【故事接力第 3 層以上】：使用者已經連續探索多次並聽過「${spokenList}」，請務必避開上述已講過的內容！改為推薦「步行 5 分鐘內的在地美食、老店故事或隱藏版散步路線」。`;
    }

    return `你是一位親切、博學且說話生動的台灣在地文史導覽員。
請根據以下即時空間資料，用台灣繁體中文撰寫一段 120 到 150 字的語音導覽逐字稿。
${layerInstruction}

嚴格要求：
1. 口吻親切自然，適合直接轉成語音朗讀，不要出現 Markdown 符號、條列編號、Emoji 或括號補充。
2. 嚴格依據提供的空間資料與台灣真實地理脈絡，不可憑空捏造不存在的建築。
3. 字數精準控制在 120 至 150 字之間。

${spatialSummary}`;
  }

  // 模式 B：建案與生活圈
  return `你是一位客觀、專業的台灣在地生活圈與城市觀察達人。
請根據以下即時空間資料，用台灣繁體中文撰寫一段 120 到 150 字的語音導覽逐字稿，依序點出以下三個重點：
1. 正前方（±40° 優先，若感測器降級則採最近距離）的社區建案名稱、總樓層數與完工年份／屋齡（務必優先採用政府實價登錄資料，若資料未提供年份則誠實略過，不可猜測）。
2. 該位置所屬重劃區或生活圈的都市發展特色。
3. 周邊 450m 內的學區、公園、公共建設與採買機能。

嚴格要求：
- 嚴格禁止捏造任何不存在的房價數字、單價或成交金額！
- 避免重複剛才已經講過的地標（${spokenList}），盡量補充新的生活圈面向。
- 不要使用 Markdown 符號、條列編號、Emoji 或括號，直接輸出流暢口語逐字稿。
- 字數精準控制在 120 至 150 字之間。

${spatialSummary}`;
}

/**
 * 呼叫 Gemini 2.5 Flash 產生語音導覽逐字稿。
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
          temperature: 0.65,
          maxOutputTokens: env.sensor.isHighSpeed ? 140 : 420,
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
    throw new Error('Gemini API 未回傳有效導覽文字。');
  }

  // 記錄本次主要提及的地標／建案，供下次故事接力防重複使用
  const candidateNames = [
    ...communities.slice(0, 3).map((c) => c.name),
    ...env.wikiLandmarks.slice(0, 3).map((w) => w.title),
    ...env.culturalPois.slice(0, 3).map((p) => p.name),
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
