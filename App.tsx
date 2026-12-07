import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Haptics from 'expo-haptics';
import * as Linking from 'expo-linking';
import * as Location from 'expo-location';
import { StatusBar } from 'expo-status-bar';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  Easing,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  StatusBar as RNStatusBar,
  StyleSheet,
  Text,
  useColorScheme,
  useWindowDimensions,
  View,
} from 'react-native';
import { BulletTranscript } from './components/BulletTranscript';
import { DecisionBanner } from './components/DecisionBanner';
import {
  DARK_THEME,
  FONT_STEPS,
  FontScaleLevel,
  LIGHT_THEME,
  ThemePreference,
  ThemeTokens,
  VoiceStyle,
} from './components/theme';
import { DriverDecision } from './services/driverDecisionService';
import { generateNarrationScript } from './services/geminiService';
import {
  checkInitialNotificationTrigger,
  setupGeofenceNotifications,
  subscribeGeofenceNotificationTrigger,
  syncGeofencesForPosition,
} from './services/geofenceService';
import {
  CommunityVersionInfo,
  findNearbyCommunities,
  getCommunityVersionInfo,
  initCommunityStore,
  syncCommunityDatabase,
} from './services/localCommunityService';
import {
  getSpatialEnvironment,
  SpatialEnvironmentData,
} from './services/locationService';
import { SPATIAL_CONFIG } from './services/spatialConfig';
import { speakNarration, stopNarration } from './services/speechService';

type WalkieState = 'idle' | 'locating' | 'speaking';

const THEME_PREF_KEY = '@geovoice/theme_pref_v1';
const FONT_SCALE_KEY = '@geovoice/font_scale_v1';
const VOICE_STYLE_KEY = '@geovoice/voice_style_v1';

const TOP_SAFE_PADDING =
  Platform.OS === 'android' ? (RNStatusBar.currentHeight ?? 24) + 14 : 14;

export default function App() {
  const { width } = useWindowDimensions();
  const { height } = useWindowDimensions();
  const systemScheme = useColorScheme();
  const isLandscape = width > height && width >= 560;

  const [walkieState, setWalkieState] = useState<WalkieState>('idle');
  const [areaName, setAreaName] = useState<string>('準備探索');
  const [telemetryChips, setTelemetryChips] = useState<string[]>(['待機中']);
  const [transcript, setTranscript] = useState<string>(
    [
      '• 載客熱點：自動掃描 450m 軌道站、醫院、學校與高活絡商圈',
      '• 社區聚落：離線比對全台社區樓層與車頭相對方位',
      '• 時段天氣：結合即時降雨、國定假日與尖離峰客群預判',
    ].join('\n')
  );
  const [dbVersion, setDbVersion] = useState<CommunityVersionInfo>(
    getCommunityVersionInfo()
  );
  const [isSyncingDb, setIsSyncingDb] = useState<boolean>(false);
  const [themePref, setThemePref] = useState<ThemePreference>('auto');
  const [fontScale, setFontScale] = useState<FontScaleLevel>(1.0);
  const [voiceStyle, setVoiceStyle] = useState<VoiceStyle>('brief');
  const [decision, setDecision] = useState<DriverDecision | null>(null);

  const theme = useMemo<ThemeTokens>(() => {
    const resolvedDark =
      themePref === 'dark' ||
      (themePref === 'auto' && systemScheme !== 'light');
    return resolvedDark ? DARK_THEME : LIGHT_THEME;
  }, [themePref, systemScheme]);

  const walkieStateRef = useRef<WalkieState>(walkieState);
  const voiceStyleRef = useRef<VoiceStyle>(voiceStyle);
  const pulseAnim = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    walkieStateRef.current = walkieState;
  }, [walkieState]);

  useEffect(() => {
    voiceStyleRef.current = voiceStyle;
  }, [voiceStyle]);

  useEffect(() => {
    Promise.all([
      AsyncStorage.getItem(THEME_PREF_KEY),
      AsyncStorage.getItem(FONT_SCALE_KEY),
      AsyncStorage.getItem(VOICE_STYLE_KEY),
    ])
      .then(([savedTheme, savedScale, savedVoice]) => {
        if (
          savedTheme === 'auto' ||
          savedTheme === 'light' ||
          savedTheme === 'dark'
        ) {
          setThemePref(savedTheme);
        }
        const parsedScale = Number(savedScale);
        if (
          parsedScale === 1.0 ||
          parsedScale === 1.2 ||
          parsedScale === 1.4
        ) {
          setFontScale(parsedScale);
        }
        if (savedVoice === 'brief' || savedVoice === 'full') {
          setVoiceStyle(savedVoice);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    const duration =
      walkieState === 'locating'
        ? 700
        : walkieState === 'speaking'
          ? 950
          : 2200;
    const maxScale = walkieState === 'idle' ? 1.0 : 1.015;

    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, {
          toValue: maxScale,
          duration,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(pulseAnim, {
          toValue: 1,
          duration,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [pulseAnim, walkieState]);

  const buildTelemetryChips = (env: SpatialEnvironmentData): string[] => {
    const acc =
      env.sensor.accuracyM !== null ? `±${env.sensor.accuracyM}m` : '精度未知';
    const heading =
      env.sensor.headingDeg !== null
        ? `方位 ${env.sensor.headingDeg}°`
        : '無羅盤';
    const speed = `${env.sensor.filteredSpeedKmh} km/h`;
    const chips = [acc, heading, speed];
    if (env.weather) {
      const temp =
        env.weather.temperatureC !== null ? `${env.weather.temperatureC}°C` : '';
      chips.push(
        env.weather.isRaining
          ? `${temp ? `${temp} ` : ''}有雨`
          : temp || '晴陰'
      );
    }
    const d = new Date(env.sensor.timestamp);
    const updatedAt = `${String(d.getHours()).padStart(2, '0')}:${String(
      d.getMinutes()
    ).padStart(2, '0')} 更新`;
    chips.push(env.cacheHit ? '快取' : '即時');
    chips.push(updatedAt);
    return chips;
  };

  const startNarrationFlow = useCallback(async (forceStart = false) => {
    if (walkieStateRef.current === 'speaking' && !forceStart) {
      await stopNarration();
      setWalkieState('idle');
      return;
    }

    if (walkieStateRef.current === 'locating') {
      return;
    }

    try {
      await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    } catch {
      // 忽略無震動硬體裝置之例外
    }

    setWalkieState('locating');

    try {
      const fgPerm = await Location.requestForegroundPermissionsAsync();
      if (fgPerm.status !== 'granted') {
        setTelemetryChips(['定位未授權']);
        setTranscript('請至系統設定開啟定位權限，才能探索周邊情報。');
        setWalkieState('idle');
        return;
      }

      const env = await getSpatialEnvironment();
      setAreaName(env.address.displayName || '定位區域');
      setTelemetryChips(buildTelemetryChips(env));

      syncGeofencesForPosition(env.sensor.lat, env.sensor.lng).catch(() => {});

      const communityRadius = env.sensor.isHighSpeed
        ? SPATIAL_CONFIG.HIGH_SPEED_COMMUNITY_RADIUS_M
        : SPATIAL_CONFIG.COMMUNITY_LOCK_RADIUS_M;

      const communityCluster = await findNearbyCommunities(
        env.sensor.lat,
        env.sensor.lng,
        env.sensor.headingDeg,
        env.sensor.canUseDirectionalLock,
        env.osmBuildings,
        communityRadius
      );

      const narration = await generateNarrationScript(
        'unified',
        env,
        communityCluster
      );

      setDecision(narration.decision);
      setTranscript(narration.script);

      const spokenOutput =
        voiceStyleRef.current === 'brief'
          ? narration.voiceScript
          : narration.script;

      setWalkieState('speaking');
      await speakNarration(spokenOutput, {
        onDone: () => setWalkieState('idle'),
        onStopped: () => setWalkieState('idle'),
        onError: () => setWalkieState('idle'),
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : '探索流程發生未預期錯誤';
      setTranscript(`無法完成情報查詢：${message}`);
      setWalkieState('idle');
    }
  }, []);

  useEffect(() => {
    let mounted = true;

    const bootstrap = async () => {
      const initialVer = await initCommunityStore();
      if (mounted) setDbVersion(initialVer);

      syncCommunityDatabase()
        .then((res) => {
          if (mounted && res.updated) {
            setDbVersion(res.versionInfo);
          }
        })
        .catch(() => {});

      await setupGeofenceNotifications();
      const fg = await Location.requestForegroundPermissionsAsync();
      if (fg.status === 'granted') {
        await Location.requestBackgroundPermissionsAsync().catch(() => {});
      }

      const [initialUrl, launchedFromNotif] = await Promise.all([
        Linking.getInitialURL(),
        checkInitialNotificationTrigger(),
      ]);
      const launchedFromDeepLink =
        Boolean(initialUrl) &&
        initialUrl!.startsWith(SPATIAL_CONFIG.NARRATE_DEEP_LINK);

      if (mounted && (launchedFromDeepLink || launchedFromNotif)) {
        startNarrationFlow(true);
      }
    };

    bootstrap();

    const linkSub = Linking.addEventListener('url', ({ url }) => {
      if (url && url.startsWith(SPATIAL_CONFIG.NARRATE_DEEP_LINK)) {
        startNarrationFlow(true);
      }
    });

    const notifUnsub = subscribeGeofenceNotificationTrigger(() => {
      startNarrationFlow(true);
    });

    return () => {
      mounted = false;
      linkSub.remove();
      notifUnsub();
      stopNarration().catch(() => {});
    };
  }, [startNarrationFlow]);

  const handleManualDbSync = async () => {
    if (isSyncingDb) return;
    setIsSyncingDb(true);
    const res = await syncCommunityDatabase();
    setDbVersion(res.versionInfo);
    setIsSyncingDb(false);
    if (res.updated) {
      setTranscript(
        `建案資料庫已更新至 ${res.versionInfo.version}（共 ${res.versionInfo.count} 筆）。`
      );
    }
  };

  const handleCycleTheme = async () => {
    const order: ThemePreference[] = ['auto', 'light', 'dark'];
    const next = order[(order.indexOf(themePref) + 1) % order.length];
    setThemePref(next);
    await AsyncStorage.setItem(THEME_PREF_KEY, next).catch(() => {});
  };

  const handleToggleVoiceStyle = async () => {
    const next: VoiceStyle = voiceStyle === 'brief' ? 'full' : 'brief';
    setVoiceStyle(next);
    await AsyncStorage.setItem(VOICE_STYLE_KEY, next).catch(() => {});
  };

  const handleStepFont = async (delta: -1 | 1) => {
    const idx = FONT_STEPS.indexOf(fontScale);
    const nextIdx = Math.max(0, Math.min(FONT_STEPS.length - 1, idx + delta));
    const nextScale = FONT_STEPS[nextIdx];
    setFontScale(nextScale);
    await AsyncStorage.setItem(FONT_SCALE_KEY, String(nextScale)).catch(
      () => {}
    );
  };

  const themeLabel =
    themePref === 'auto' ? '自動' : themePref === 'light' ? '日間' : '夜間';
  const voiceLabel = voiceStyle === 'brief' ? '快報' : '詳報';

  const buttonLabel =
    walkieState === 'idle'
      ? '探索情報'
      : walkieState === 'locating'
        ? '掃描周圍中...'
        : '播報中（點擊停止）';

  const buttonSubLabel =
    walkieState === 'idle'
      ? '點擊即時播報周圍熱點與時段客群'
      : walkieState === 'locating'
        ? '正在融合 GPS、社區與商圈資料'
        : '點擊此處可立即停止語音';

  const statusDotColor =
    walkieState === 'speaking'
      ? theme.speakingBorder
      : walkieState === 'locating'
        ? theme.locatingBorder
        : theme.accent;

  const horizontalPadding = width >= 700 ? 32 : 20;
  const isMinFont = fontScale <= FONT_STEPS[0];
  const isMaxFont = fontScale >= FONT_STEPS[FONT_STEPS.length - 1];

  const renderDisplayToolbar = () => (
    <View style={styles.toolbarRow}>
      <View style={styles.brandCluster}>
        <View
          style={[styles.statusDot, { backgroundColor: statusDotColor }]}
        />
        <Text style={[styles.brandTitle, { color: theme.textPrimary }]}>
          GeoVoice
        </Text>
      </View>

      <View style={styles.controlsCluster}>
        <Pressable
          hitSlop={8}
          style={({ pressed }) => [
            styles.toolbarPill,
            {
              backgroundColor: theme.pillBg,
              borderColor: theme.border,
              opacity: pressed ? 0.75 : 1,
            },
          ]}
          onPress={handleToggleVoiceStyle}
        >
          <Text style={[styles.toolbarText, { color: theme.textPrimary }]}>
            {voiceLabel}
          </Text>
        </Pressable>

        <Pressable
          hitSlop={8}
          style={({ pressed }) => [
            styles.toolbarPill,
            {
              backgroundColor: theme.pillBg,
              borderColor: theme.border,
              opacity: pressed ? 0.75 : 1,
            },
          ]}
          onPress={handleCycleTheme}
        >
          <Text style={[styles.toolbarText, { color: theme.textPrimary }]}>
            {themeLabel}
          </Text>
        </Pressable>

        <View style={styles.fontControls}>
          <Pressable
            hitSlop={8}
            disabled={isMinFont}
            style={({ pressed }) => [
              styles.fontStepBtn,
              {
                backgroundColor: theme.pillBg,
                borderColor: theme.border,
                opacity: isMinFont ? 0.35 : pressed ? 0.7 : 1,
              },
            ]}
            onPress={() => handleStepFont(-1)}
          >
            <Text style={[styles.toolbarText, { color: theme.textPrimary }]}>
              A-
            </Text>
          </Pressable>
          <Text style={[styles.fontScaleBadge, { color: theme.textSecondary }]}>
            {fontScale.toFixed(1)}x
          </Text>
          <Pressable
            hitSlop={8}
            disabled={isMaxFont}
            style={({ pressed }) => [
              styles.fontStepBtn,
              {
                backgroundColor: theme.pillBg,
                borderColor: theme.border,
                opacity: isMaxFont ? 0.35 : pressed ? 0.7 : 1,
              },
            ]}
            onPress={() => handleStepFont(1)}
          >
            <Text style={[styles.toolbarText, { color: theme.textPrimary }]}>
              A+
            </Text>
          </Pressable>
        </View>
      </View>
    </View>
  );

  const renderExploreButton = () => (
    <Animated.View
      style={[
        styles.exploreBtnWrapper,
        {
          transform: [{ scale: pulseAnim }],
        },
      ]}
    >
      <Pressable
        style={({ pressed }) => [
          styles.mainButton,
          {
            height: isLandscape ? 92 : 76,
            backgroundColor:
              walkieState === 'speaking'
                ? theme.speakingBg
                : walkieState === 'locating'
                  ? theme.locatingBg
                  : theme.accent,
            borderColor:
              walkieState === 'speaking'
                ? theme.speakingBorder
                : walkieState === 'locating'
                  ? theme.locatingBorder
                  : theme.accent,
            shadowColor:
              walkieState === 'speaking'
                ? theme.speakingBorder
                : walkieState === 'locating'
                  ? theme.locatingBorder
                  : theme.accent,
            opacity: pressed ? 0.9 : 1,
            transform: [{ scale: pressed ? 0.985 : 1 }],
          },
        ]}
        onPress={() => startNarrationFlow(false)}
      >
        <View style={styles.mainButtonTitleRow}>
          {walkieState === 'locating' && (
            <ActivityIndicator
              size="small"
              color={theme.locatingBorder}
              style={styles.loadingSpinner}
            />
          )}
          <Text
            style={[
              styles.mainButtonText,
              {
                color: walkieState === 'idle' ? '#FFFFFF' : theme.textPrimary,
                fontSize: Math.round(19 * Math.min(fontScale, 1.2)),
              },
            ]}
          >
            {buttonLabel}
          </Text>
        </View>
        <Text
          style={[
            styles.mainButtonSubText,
            {
              color:
                walkieState === 'idle'
                  ? 'rgba(255, 255, 255, 0.82)'
                  : theme.textSecondary,
              fontSize: Math.round(12 * Math.min(fontScale, 1.15)),
            },
          ]}
          numberOfLines={1}
        >
          {buttonSubLabel}
        </Text>
      </Pressable>
    </Animated.View>
  );

  const renderInfoCard = () => (
    <View
      style={[
        styles.infoPanel,
        { backgroundColor: theme.cardBg, borderColor: theme.border },
      ]}
    >
      <Text
        style={[
          styles.areaTitle,
          {
            color: theme.textPrimary,
            fontSize: Math.round(19 * fontScale),
          },
        ]}
        numberOfLines={2}
      >
        {areaName}
      </Text>

      <View style={[styles.chipsRow, { borderBottomColor: theme.divider }]}>
        {telemetryChips.map((chip, idx) => (
          <View
            key={`${idx}-${chip}`}
            style={[
              styles.telemetryChip,
              { backgroundColor: theme.pillBg, borderColor: theme.border },
            ]}
          >
            <Text
              style={[
                styles.telemetryChipText,
                {
                  color: theme.textSecondary,
                  fontSize: Math.round(11.5 * Math.min(fontScale, 1.2)),
                },
              ]}
            >
              {chip}
            </Text>
          </View>
        ))}
      </View>

      <DecisionBanner
        decision={decision}
        theme={theme}
        fontScale={fontScale}
      />

      <ScrollView
        style={styles.transcriptBox}
        contentContainerStyle={styles.transcriptContent}
        showsVerticalScrollIndicator={false}
      >
        <BulletTranscript
          transcript={transcript}
          theme={theme}
          fontScale={fontScale}
        />
      </ScrollView>
    </View>
  );

  const renderFooter = () => (
    <Pressable
      hitSlop={8}
      style={({ pressed }) => [
        styles.footerButton,
        { opacity: pressed ? 0.65 : 1 },
      ]}
      onPress={handleManualDbSync}
    >
      <Text
        style={[
          styles.footerText,
          {
            color: theme.textSecondary,
            fontSize: Math.round(12 * Math.min(fontScale, 1.2)),
          },
        ]}
      >
        建案資料庫 v{dbVersion.version}（{dbVersion.count} 筆） ·{' '}
        {isSyncingDb ? '檢查更新中...' : '檢查更新'}
      </Text>
    </Pressable>
  );

  return (
    <SafeAreaView
      style={[
        styles.container,
        {
          backgroundColor: theme.bg,
          paddingHorizontal: horizontalPadding,
        },
      ]}
    >
      <StatusBar style={theme.isDark ? 'light' : 'dark'} />

      {isLandscape ? (
        <View style={styles.landscapeShell}>
          <View style={styles.landscapeLeft}>
            {renderDisplayToolbar()}
            {renderExploreButton()}
          </View>
          <View style={styles.landscapeRight}>
            {renderInfoCard()}
            {renderFooter()}
          </View>
        </View>
      ) : (
        <View style={styles.portraitShell}>
          {renderDisplayToolbar()}
          {renderExploreButton()}
          {renderInfoCard()}
          {renderFooter()}
        </View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    paddingTop: TOP_SAFE_PADDING,
    paddingBottom: 14,
  },
  portraitShell: {
    flex: 1,
  },
  landscapeShell: {
    flex: 1,
    flexDirection: 'row',
    gap: 20,
  },
  landscapeLeft: {
    width: '38%',
    justifyContent: 'flex-start',
    gap: 14,
  },
  landscapeRight: {
    flex: 1,
  },
  toolbarRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 4,
  },
  brandCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  brandTitle: {
    fontSize: 17,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  controlsCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  toolbarPill: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 9,
    borderWidth: 1,
  },
  toolbarText: {
    fontSize: 12,
    fontWeight: '600',
  },
  fontControls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  fontStepBtn: {
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
  },
  fontScaleBadge: {
    fontSize: 11.5,
    fontWeight: '600',
    minWidth: 30,
    textAlign: 'center',
  },
  exploreBtnWrapper: {
    width: '100%',
    marginTop: 14,
    marginBottom: 14,
  },
  mainButton: {
    width: '100%',
    borderRadius: 18,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 18,
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.22,
    shadowRadius: 12,
    elevation: 4,
  },
  mainButtonTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  loadingSpinner: {
    marginRight: 8,
  },
  mainButtonText: {
    fontWeight: '700',
    letterSpacing: 0.4,
    textAlign: 'center',
  },
  mainButtonSubText: {
    marginTop: 3,
    fontWeight: '500',
    textAlign: 'center',
  },
  infoPanel: {
    flex: 1,
    borderRadius: 20,
    padding: 18,
    borderWidth: 1,
  },
  areaTitle: {
    fontWeight: '700',
    marginBottom: 10,
    letterSpacing: -0.2,
  },
  chipsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginBottom: 14,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  telemetryChip: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 7,
    borderWidth: StyleSheet.hairlineWidth,
  },
  telemetryChipText: {
    fontWeight: '600',
  },
  transcriptBox: {
    flex: 1,
  },
  transcriptContent: {
    paddingBottom: 10,
  },
  footerButton: {
    marginTop: 10,
    alignItems: 'center',
    paddingVertical: 6,
  },
  footerText: {},
});
