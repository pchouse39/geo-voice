import { setAudioModeAsync } from 'expo-audio';
import * as Speech from 'expo-speech';

let audioConfigured = false;

/**
 * 設定背景音訊模式與 Audio Ducking（播報時自動降低背景音樂音量，支援鎖定畫面與靜音模式發聲）。
 */
export async function configureSpeechAudioMode(): Promise<void> {
  if (audioConfigured) return;
  try {
    await setAudioModeAsync({
      playsInSilentMode: true,
      shouldPlayInBackground: true,
      interruptionMode: 'duckOthers',
    });
    audioConfigured = true;
  } catch (err) {
    console.warn('[SpeechService] 無法設定音訊模式:', err);
  }
}

export interface SpeakCallbacks {
  onStart?: () => void;
  onDone?: () => void;
  onStopped?: () => void;
  onError?: (error: Error) => void;
}

/**
 * 停止目前語音朗讀。
 */
export async function stopNarration(): Promise<void> {
  try {
    await Speech.stop();
  } catch {
    // 忽略停止時的非關鍵例外
  }
}

/**
 * 查詢是否正在朗讀中。
 */
export async function isNarrating(): Promise<boolean> {
  return Speech.isSpeakingAsync();
}

/**
 * 使用 zh-TW 朗讀導覽逐字稿，並在播報前啟用 Audio Ducking 與背景音訊模式。
 */
export async function speakNarration(
  text: string,
  callbacks: SpeakCallbacks = {}
): Promise<void> {
  await configureSpeechAudioMode();
  await stopNarration();

  // 將條列符號、冒號與換行轉為自然語音停頓，避免 TTS 唸出符號或語氣斷裂
  const spokenText = text
    .replace(/^[•\-*]\s*/gm, '')
    .replace(/[：:]/g, '，')
    .replace(/\r?\n+/g, '。')
    .trim();

  Speech.speak(spokenText, {
    language: 'zh-TW',
    pitch: 1.0,
    rate: 1.02,
    onStart: () => {
      callbacks.onStart?.();
    },
    onDone: () => {
      callbacks.onDone?.();
    },
    onStopped: () => {
      callbacks.onStopped?.();
    },
    onError: (err) => {
      callbacks.onError?.(
        err instanceof Error ? err : new Error(String(err))
      );
    },
  });
}
