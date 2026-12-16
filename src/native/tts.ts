import { Capacitor, registerPlugin } from "@capacitor/core";

export interface NativeTtsPlugin {
  speak(options: { text: string; language?: string; rate?: number }): Promise<{ started: boolean }>;
  stop(): Promise<{ stopped: boolean }>;
  isSpeaking(): Promise<{ speaking: boolean }>;
}

const NativeTts = registerPlugin<NativeTtsPlugin>("NativeTts");

/**
 * 呼叫 Android 原生 TextToSpeech（zh-TW）與 AudioManager Ducking，完全離線發聲；
 * 於瀏覽器預覽環境退回 Web SpeechSynthesis。
 */
export async function speakOfflineText(text: string): Promise<void> {
  const cleanText = text
    .replace(/^[•\-*]\s*/gm, "")
    .replace(/[：:]/g, "，")
    .replace(/\r?\n+/g, "。")
    .trim();
  if (!cleanText) return;

  if (Capacitor.isNativePlatform()) {
    await NativeTts.speak({ text: cleanText, language: "zh-TW", rate: 1.02 });
    return;
  }

  if (typeof window !== "undefined" && "speechSynthesis" in window) {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(cleanText);
    utter.lang = "zh-TW";
    utter.rate = 1.02;
    window.speechSynthesis.speak(utter);
  }
}

export async function stopOfflineSpeech(): Promise<void> {
  if (Capacitor.isNativePlatform()) {
    await NativeTts.stop().catch(() => undefined);
    return;
  }
  if (typeof window !== "undefined" && "speechSynthesis" in window) {
    window.speechSynthesis.cancel();
  }
}

export async function isOfflineSpeaking(): Promise<boolean> {
  if (Capacitor.isNativePlatform()) {
    try {
      const res = await NativeTts.isSpeaking();
      return Boolean(res?.speaking);
    } catch {
      return false;
    }
  }
  if (typeof window !== "undefined" && "speechSynthesis" in window) {
    return window.speechSynthesis.speaking;
  }
  return false;
}
