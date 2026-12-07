import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { DriverDecision } from '../services/driverDecisionService';
import { FontScaleLevel, ThemeTokens } from './theme';

interface DecisionBannerProps {
  decision: DriverDecision | null;
  theme: ThemeTokens;
  fontScale: FontScaleLevel;
}

/**
 * 顯示載客決策動作、熱度分數與客群週轉屬性橫幅。
 */
export function DecisionBanner({
  decision,
  theme,
  fontScale,
}: DecisionBannerProps) {
  if (!decision) return null;

  const accentColor =
    decision.action === 'stay'
      ? theme.speakingBorder
      : decision.action === 'cruise'
        ? theme.locatingBorder
        : theme.textSecondary;

  const bannerBg =
    decision.action === 'stay'
      ? theme.speakingBg
      : decision.action === 'cruise'
        ? theme.locatingBg
        : theme.pillBg;

  return (
    <View
      style={[
        styles.banner,
        { backgroundColor: bannerBg, borderColor: accentColor },
      ]}
    >
      <View style={styles.topRow}>
        <Text
          style={[
            styles.actionText,
            {
              color: theme.textPrimary,
              fontSize: Math.round(14.5 * Math.min(fontScale, 1.25)),
            },
          ]}
        >
          {decision.actionLabel}
        </Text>
        <Text
          style={[
            styles.scoreText,
            {
              color: accentColor,
              fontSize: Math.round(13 * Math.min(fontScale, 1.2)),
            },
          ]}
        >
          熱度 {decision.heatScore}
        </Text>
      </View>
      <Text
        style={[
          styles.subText,
          {
            color: theme.textSecondary,
            fontSize: Math.round(12 * Math.min(fontScale, 1.2)),
          },
        ]}
        numberOfLines={2}
      >
        {decision.tripProfile}
        {decision.moveSuggestion ? ` ｜ ${decision.moveSuggestion}` : ''}
      </Text>
    </View>
  );
}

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
  actionText: {
    fontWeight: '700',
  },
  scoreText: {
    fontWeight: '700',
  },
  subText: {
    fontWeight: '500',
    lineHeight: 17,
  },
});
