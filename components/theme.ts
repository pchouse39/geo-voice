import { Platform } from 'react-native';

export const SYSTEM_FONT_REGULAR = Platform.select({
  android: 'sans-serif',
  ios: 'System',
  default: 'System',
});

export const SYSTEM_FONT_MEDIUM = Platform.select({
  android: 'sans-serif-medium',
  ios: 'System',
  default: 'System',
});

// Android 關閉額外字體內邊距並改用 simple 斷行策略以加速多行 CJK 排版
export const FAST_TEXT_PROPS =
  Platform.OS === 'android'
    ? ({ includeFontPadding: false, textBreakStrategy: 'simple' } as const)
    : ({} as const);

export interface ThemeTokens {
  isDark: boolean;
  bg: string;
  cardBg: string;
  pillBg: string;
  border: string;
  divider: string;
  textPrimary: string;
  textSecondary: string;
  transcriptText: string;
  accent: string;
  badgeBg: string;
  badgeText: string;
  locatingBg: string;
  locatingBorder: string;
  speakingBg: string;
  speakingBorder: string;
}

export const DARK_THEME: ThemeTokens = {
  isDark: true,
  bg: '#000000',
  cardBg: '#1C1C1E',
  pillBg: '#2C2C2E',
  border: 'rgba(255, 255, 255, 0.08)',
  divider: 'rgba(255, 255, 255, 0.1)',
  textPrimary: '#FFFFFF',
  textSecondary: '#8E8E93',
  transcriptText: '#E5E5EA',
  accent: '#0A84FF',
  badgeBg: 'rgba(10, 132, 255, 0.16)',
  badgeText: '#64D2FF',
  locatingBg: '#241B0D',
  locatingBorder: '#FF9F0A',
  speakingBg: '#0D2416',
  speakingBorder: '#30D158',
};

export const LIGHT_THEME: ThemeTokens = {
  isDark: false,
  bg: '#F2F2F7',
  cardBg: '#FFFFFF',
  pillBg: '#E5E5EA',
  border: 'rgba(0, 0, 0, 0.08)',
  divider: 'rgba(0, 0, 0, 0.1)',
  textPrimary: '#000000',
  textSecondary: '#48484A',
  transcriptText: '#1C1C1E',
  accent: '#007AFF',
  badgeBg: 'rgba(0, 122, 255, 0.12)',
  badgeText: '#0051A8',
  locatingBg: '#FFF4E5',
  locatingBorder: '#FF9500',
  speakingBg: '#E8F8EE',
  speakingBorder: '#34C759',
};
