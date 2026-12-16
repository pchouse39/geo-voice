import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { GuideContext } from '../services/guideContextService';
import {
  FAST_TEXT_PROPS,
  SYSTEM_FONT_MEDIUM,
  SYSTEM_FONT_REGULAR,
  ThemeTokens,
} from './theme';

interface GuideBannerProps {
  guideContext: GuideContext | null;
  theme: ThemeTokens;
}

/**
 * 顯示區域導遊街區氛圍、步行建議與首站推薦橫幅（跟隨系統字級）。
 */
export const GuideBanner = React.memo(function GuideBanner({
  guideContext,
  theme,
}: GuideBannerProps) {
  if (!guideContext) return null;

  const accentColor =
    guideContext.atmosphereTone === 'heritage'
      ? theme.speakingBorder
      : guideContext.atmosphereTone === 'vibrant'
        ? theme.locatingBorder
        : theme.accent;

  const bannerBg =
    guideContext.atmosphereTone === 'heritage'
      ? theme.speakingBg
      : guideContext.atmosphereTone === 'vibrant'
        ? theme.locatingBg
        : theme.badgeBg;

  return (
    <View
      style={[
        styles.banner,
        { backgroundColor: bannerBg, borderColor: accentColor },
      ]}
    >
      <View style={styles.topRow}>
        <Text
          {...FAST_TEXT_PROPS}
          style={[styles.vibeText, { color: theme.textPrimary }]}
        >
          {guideContext.districtVibe}
        </Text>
        <Text
          {...FAST_TEXT_PROPS}
          style={[styles.walkBadgeText, { color: accentColor }]}
        >
          {guideContext.walkBadge}
        </Text>
      </View>
      <Text
        {...FAST_TEXT_PROPS}
        style={[styles.subText, { color: theme.textSecondary }]}
        numberOfLines={2}
      >
        {guideContext.vibeSummary}
        {guideContext.nearestLandmarkHint
          ? ` ｜ ${guideContext.nearestLandmarkHint}`
          : ''}
      </Text>
    </View>
  );
});

const styles = StyleSheet.create({
  banner: {
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 9,
    marginBottom: 12,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 2,
  },
  vibeText: {
    fontFamily: SYSTEM_FONT_MEDIUM,
    fontSize: 14.5,
    fontWeight: '700',
  },
  walkBadgeText: {
    fontFamily: SYSTEM_FONT_MEDIUM,
    fontSize: 12.5,
    fontWeight: '700',
  },
  subText: {
    fontFamily: SYSTEM_FONT_REGULAR,
    fontSize: 12,
    lineHeight: 17,
  },
});
