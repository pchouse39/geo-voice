import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import {
  FAST_TEXT_PROPS,
  SYSTEM_FONT_MEDIUM,
  SYSTEM_FONT_REGULAR,
  ThemeTokens,
} from './theme';

interface BulletTranscriptProps {
  transcript: string;
  theme: ThemeTokens;
}

/**
 * 將條列式導覽文字解析為結構化微卡片呈現（跟隨系統字級與靜態字體優化）。
 */
export const BulletTranscript = React.memo(function BulletTranscript({
  transcript,
  theme,
}: BulletTranscriptProps) {
  const lines = transcript
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const hasBullets = lines.some((l) => l.startsWith('•') || l.startsWith('-'));

  if (!hasBullets) {
    return (
      <Text
        {...FAST_TEXT_PROPS}
        style={[styles.plainText, { color: theme.transcriptText }]}
      >
        {transcript}
      </Text>
    );
  }

  const cardBg = theme.isDark
    ? 'rgba(255, 255, 255, 0.04)'
    : 'rgba(0, 0, 0, 0.03)';

  return (
    <View style={styles.bulletList}>
      {lines.map((line, index) => {
        const cleanLine = line.replace(/^[•\-]\s*/, '');
        const colonIdx = cleanLine.search(/[：:]/);
        const hasLabel = colonIdx > 0 && colonIdx <= 10;
        const label = hasLabel ? cleanLine.slice(0, colonIdx) : '';
        const body = hasLabel ? cleanLine.slice(colonIdx + 1).trim() : cleanLine;

        return (
          <View
            key={`${index}-${label}`}
            style={[
              styles.bulletCard,
              { backgroundColor: cardBg, borderColor: theme.border },
            ]}
          >
            {hasLabel ? (
              <View style={styles.bulletHeader}>
                <View
                  style={[styles.bulletDot, { backgroundColor: theme.accent }]}
                />
                <Text
                  {...FAST_TEXT_PROPS}
                  style={[styles.bulletLabel, { color: theme.badgeText }]}
                >
                  {label}
                </Text>
              </View>
            ) : null}
            <Text
              {...FAST_TEXT_PROPS}
              style={[styles.transcriptText, { color: theme.transcriptText }]}
            >
              {body}
            </Text>
          </View>
        );
      })}
    </View>
  );
});

const styles = StyleSheet.create({
  bulletList: {
    gap: 10,
  },
  bulletCard: {
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  bulletHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 4,
  },
  bulletDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  bulletLabel: {
    fontFamily: SYSTEM_FONT_MEDIUM,
    fontSize: 13,
    fontWeight: '700',
    letterSpacing: 0.3,
  },
  plainText: {
    fontFamily: SYSTEM_FONT_REGULAR,
    fontSize: 15.5,
    lineHeight: 25,
  },
  transcriptText: {
    fontFamily: SYSTEM_FONT_REGULAR,
    fontSize: 15,
    lineHeight: 23,
  },
});
