export type ThemePreference = 'auto' | 'light' | 'dark';
export type VoiceStyle = 'brief' | 'full';
export type FontScaleLevel = 1.0 | 1.2 | 1.4;

export const FONT_STEPS: FontScaleLevel[] = [1.0, 1.2, 1.4];

export interface ThemeTokens {
  isDark: boolean;
  bg: string;
  cardBg: string;
  trackBg: string;
  pillBg: string;
  border: string;
  divider: string;
  textPrimary: string;
  textSecondary: string;
  transcriptText: string;
  accent: string;
  badgeBg: string;
  badgeText: string;
  idleRing: string;
  locatingBg: string;
  locatingBorder: string;
  locatingRing: string;
  speakingBg: string;
  speakingBorder: string;
  speakingRing: string;
}

export const DARK_THEME: ThemeTokens = {
  isDark: true,
  bg: '#000000',
  cardBg: '#1C1C1E',
  trackBg: '#1C1C1E',
  pillBg: '#2C2C2E',
  border: 'rgba(255, 255, 255, 0.08)',
  divider: 'rgba(255, 255, 255, 0.1)',
  textPrimary: '#FFFFFF',
  textSecondary: '#8E8E93',
  transcriptText: '#E5E5EA',
  accent: '#0A84FF',
  badgeBg: 'rgba(10, 132, 255, 0.16)',
  badgeText: '#64D2FF',
  idleRing: 'rgba(10, 132, 255, 0.45)',
  locatingBg: '#241B0D',
  locatingBorder: '#FF9F0A',
  locatingRing: 'rgba(255, 159, 10, 0.55)',
  speakingBg: '#0D2416',
  speakingBorder: '#30D158',
  speakingRing: 'rgba(48, 209, 88, 0.55)',
};

export const LIGHT_THEME: ThemeTokens = {
  isDark: false,
  bg: '#F2F2F7',
  cardBg: '#FFFFFF',
  trackBg: '#E5E5EA',
  pillBg: '#E5E5EA',
  border: 'rgba(0, 0, 0, 0.08)',
  divider: 'rgba(0, 0, 0, 0.1)',
  textPrimary: '#000000',
  textSecondary: '#48484A',
  transcriptText: '#1C1C1E',
  accent: '#007AFF',
  badgeBg: 'rgba(0, 122, 255, 0.12)',
  badgeText: '#0051A8',
  idleRing: 'rgba(0, 122, 255, 0.35)',
  locatingBg: '#FFF4E5',
  locatingBorder: '#FF9500',
  locatingRing: 'rgba(255, 149, 0, 0.45)',
  speakingBg: '#E8F8EE',
  speakingBorder: '#34C759',
  speakingRing: 'rgba(52, 199, 89, 0.45)',
};
