import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { FontScaleLevel, ThemeTokens } from './theme';

interface BulletTranscriptProps {
  transcript: string;
  theme: ThemeTokens;
  fontScale: FontScaleLevel;
}

/**
 * 將條列式情報文字解析為結構化微卡片呈現。
 */
export function BulletTranscript({
  transcript,
  theme,
  fontScale,
}: BulletTranscriptProps) {
  const lines = transcript
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const hasBullets = lines.some((l) => l.startsWith('•') || l.startsWith('-'));

  if (!hasBullets) {
    return (
      <Text
        style={[
          styles.transcriptText,
          {
            color: theme.transcriptText,
            fontSize: Math.round(15.5 * fontScale),
            lineHeight: Math.round(25 * fontScale),
          },
        ]}
      >
        {transcript}
      </Text>
    );
  }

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
              {
                backgroundColor: theme.isDark
                  ? 'rgba(255, 255, 255, 0.04)'
                  : 'rgba(0, 0, 0, 0.03)',
                borderColor: theme.border,
              },
            ]}
          >
            {hasLabel ? (
              <View style={styles.bulletHeader}>
                <View
                  style={[styles.bulletDot, { backgroundColor: theme.accent }]}
                />
                <Text
                  style={[
                    styles.bulletLabel,
                    {
                      color: theme.badgeText,
                      fontSize: Math.round(13 * Math.min(fontScale, 1.25)),
                    },
                  ]}
                >
                  {label}
                </Text>
              </View>
            ) : null}
            <Text
              style={[
                styles.transcriptText,
                {
                  color: theme.transcriptText,
                  fontSize: Math.round(15 * fontScale),
                  lineHeight: Math.round(23 * fontScale),
                },
              ]}
            >
              {body}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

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
    fontWeight: '700',
  },
  transcriptText: {},
});
