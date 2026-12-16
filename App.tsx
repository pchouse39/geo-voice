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
import appConfig from './app.json';
import { BulletTranscript } from './components/BulletTranscript';
import { GuideBanner } from './components/GuideBanner';
import {
  DARK_THEME,
  FAST_TEXT_PROPS,
  LIGHT_THEME,
  SYSTEM_FONT_MEDIUM,
  SYSTEM_FONT_REGULAR,
  ThemeTokens,
} from './components/theme';
import {
  checkAndSyncOfflineDatabases,
  DataUpdateStatus,
  initOfflineDataStore,
} from './services/dataUpdateService';
import { generateNarrationScript } from './services/geminiService';
import { GuideContext } from './services/guideContextService';
import {
  checkInitialNotificationTrigger,
  setupGeofenceNotifications,
  subscribeGeofenceNotificationTrigger,
  syncGeofencesForPosition,
} from './services/geofenceService';
import {
  getSpatialEnvironment,
  SpatialEnvironmentData,
} from './services/locationService';
import { SPATIAL_CONFIG } from './services/spatialConfig';
import { speakNarration, stopNarration } from './services/speechService';

type ExploreState = 'idle' | 'locating';

const TOP_SAFE_PADDING =
  Platform.OS === 'android' ? (RNStatusBar.currentHeight ?? 24) + 12 : 12;

export default function App() {
  const { width, height } = useWindowDimensions();
  const systemScheme = useColorScheme();
  const isLandscape = width > height && width >= 560;

  const [exploreState, setExploreState] = useState<ExploreState>('idle');
  const [isSpeaking, setIsSpeaking] = useState<boolean>(false);
  const [areaName, setAreaName] = useState<string>('');
  const [telemetryChips, setTelemetryChips] = useState<string[]>(['待機中']);
  const [transcript, setTranscript] = useState<string>(
    [
      '• 區域亮點：自動掃描 450m 古蹟、景點、廟宇與特色街區',
      '• 在地故事：串接維基百科史料摘要，講解地名與歷史脈絡',
      '• 交通補給：整合即時天氣、最近軌道站點與超商公廁',
    ].join('\n')
  );
  const [hasExplored, setHasExplored] = useState<boolean>(false);
  const [guideContext, setGuideContext] = useState<GuideContext | null>(null);
  const [updateStatus, setUpdateStatus] = useState<DataUpdateStatus | null>(null);

  const theme = useMemo<ThemeTokens>(
    () => (systemScheme === 'light' ? LIGHT_THEME : DARK_THEME),
    [systemScheme]
  );

  const exploreStateRef = useRef<ExploreState>(exploreState);
  const recentLandmarksRef = useRef<Array<{ name: string; ts: number }>>([]);
  const pulseAnim = useRef(new Animated.Value(1)).current;
  const updateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    exploreStateRef.current = exploreState;
  }, [exploreState]);

  useEffect(() => {
    const duration = exploreState === 'locating' ? 700 : 2200;
    const maxScale = exploreState === 'idle' ? 1.0 : 1.015;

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
  }, [pulseAnim, exploreState]);

  const reportUpdateStatus = useCallback((status: DataUpdateStatus) => {
    setUpdateStatus(status);
    if (updateTimerRef.current) {
      clearTimeout(updateTimerRef.current);
      updateTimerRef.current = null;
    }
    if (
      status.phase === 'updated' ||
      status.phase === 'up_to_date' ||
      status.phase === 'error'
    ) {
      updateTimerRef.current = setTimeout(() => {
        setUpdateStatus(null);
      }, 4500);
    }
  }, []);

  const buildTelemetryChips = (env: SpatialEnvironmentData): string[] => {
    const chips: string[] = [];
    if (env.sensor.accuracyM !== null) {
      chips.push(`±${env.sensor.accuracyM}m`);
    }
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

  const speakCurrentTranscript = useCallback(async (textToSpeak: string) => {
    if (!textToSpeak.trim()) return;
    setIsSpeaking(true);
    await speakNarration(textToSpeak, {
      onDone: () => setIsSpeaking(false),
      onStopped: () => setIsSpeaking(false),
      onError: () => setIsSpeaking(false),
    });
  }, []);

  const handleToggleSpeech = useCallback(async () => {
    if (isSpeaking) {
      await stopNarration();
      setIsSpeaking(false);
      return;
    }
    await speakCurrentTranscript(transcript);
  }, [isSpeaking, speakCurrentTranscript, transcript]);

  const startExploreFlow = useCallback(
    async (autoSpeak = false) => {
      if (exploreStateRef.current === 'locating') {
        return;
      }

      if (isSpeaking) {
        await stopNarration();
        setIsSpeaking(false);
      }

      try {
        await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      } catch {
        // 忽略無震動硬體裝置之例外
      }

      setExploreState('locating');

      try {
        const fgPerm = await Location.requestForegroundPermissionsAsync();
        if (fgPerm.status !== 'granted') {
          setTelemetryChips(['定位未授權']);
          setTranscript('請至系統設定開啟定位權限，才能探索周邊文化景點與補給。');
          setExploreState('idle');
          return;
        }

        const env = await getSpatialEnvironment();
        const resolvedArea = env.address.displayName || '定位區域';
        setAreaName(resolvedArea);
        setTelemetryChips(buildTelemetryChips(env));

        syncGeofencesForPosition(env.sensor.lat, env.sensor.lng).catch(() => {});

        const now = Date.now();
        const activeRecent = recentLandmarksRef.current
          .filter((item) => now - item.ts <= 30 * 60 * 1000)
          .map((item) => item.name);

        const narration = await generateNarrationScript(
          env,
          activeRecent.slice(-3)
        );

        if (narration.referencedLandmarks.length > 0) {
          const updated = [
            ...recentLandmarksRef.current.filter(
              (item) => now - item.ts <= 30 * 60 * 1000
            ),
            ...narration.referencedLandmarks.map((name) => ({ name, ts: now })),
          ];
          recentLandmarksRef.current = updated.slice(-6);
        }

        setGuideContext(narration.guideContext);
        setTranscript(narration.script);
        setHasExplored(true);
        setExploreState('idle');

        // 預設不自動語音，僅於背景通知/捷徑明確要求或手動觸發語音時播報
        if (autoSpeak) {
          await speakCurrentTranscript(narration.script);
        }
      } catch (err) {
        const message =
          err instanceof Error ? err.message : '探索流程發生未預期錯誤';
        setTranscript(`無法完成導覽查詢：${message}`);
        setExploreState('idle');
      }
    },
    [isSpeaking, speakCurrentTranscript]
  );

  const handleCheckDataUpdate = useCallback(
    async (manual = false) => {
      await checkAndSyncOfflineDatabases({
        onStatus: reportUpdateStatus,
        notifyOnUpdate: true,
        notifyOnUpToDate: manual,
      });
    },
    [reportUpdateStatus]
  );

  useEffect(() => {
    let mounted = true;

    const bootstrap = async () => {
      await initOfflineDataStore();
      checkAndSyncOfflineDatabases({
        onStatus: (status) => {
          if (mounted && (status.phase === 'downloading' || status.phase === 'updated')) {
            reportUpdateStatus(status);
          }
        },
        notifyOnUpdate: true,
        notifyOnUpToDate: false,
      }).catch(() => {});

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
        startExploreFlow(launchedFromNotif);
      }
    };

    bootstrap();

    const linkSub = Linking.addEventListener('url', ({ url }) => {
      if (url && url.startsWith(SPATIAL_CONFIG.NARRATE_DEEP_LINK)) {
        startExploreFlow(false);
      }
    });

    const notifUnsub = subscribeGeofenceNotificationTrigger(() => {
      startExploreFlow(true);
    });

    return () => {
      mounted = false;
      if (updateTimerRef.current) clearTimeout(updateTimerRef.current);
      linkSub.remove();
      notifUnsub();
      stopNarration().catch(() => {});
    };
  }, [reportUpdateStatus, startExploreFlow]);

  const horizontalPadding = width >= 700 ? 32 : 18;
  const buttonTitle =
    exploreState === 'locating'
      ? '定位探索中...'
      : areaName || '啟動導覽';
  const buttonSubLabel =
    exploreState === 'locating'
      ? '正在掃描景點、維基史料與補給站點'
      : areaName
        ? '點擊重新探索此區'
        : '探索周邊文化景點與生活補給';

  const renderStartButton = () => (
    <Animated.View
      style={[
        styles.exploreBtnWrapper,
        { transform: [{ scale: pulseAnim }] },
      ]}
    >
      <Pressable
        style={({ pressed }) => [
          styles.mainButton,
          {
            height: isLandscape ? 84 : 72,
            backgroundColor:
              exploreState === 'locating' ? theme.locatingBg : theme.accent,
            borderColor:
              exploreState === 'locating' ? theme.locatingBorder : theme.accent,
            shadowColor:
              exploreState === 'locating' ? theme.locatingBorder : theme.accent,
            opacity: pressed ? 0.9 : 1,
            transform: [{ scale: pressed ? 0.985 : 1 }],
          },
        ]}
        onPress={() => startExploreFlow(false)}
      >
        <View style={styles.mainButtonTitleRow}>
          {exploreState === 'locating' && (
            <ActivityIndicator
              size="small"
              color={theme.locatingBorder}
              style={styles.loadingSpinner}
            />
          )}
          <Text
            {...FAST_TEXT_PROPS}
            style={[
              styles.mainButtonText,
              {
                color: exploreState === 'locating' ? theme.textPrimary : '#FFFFFF',
              },
            ]}
            numberOfLines={1}
          >
            {buttonTitle}
          </Text>
        </View>
        <Text
          {...FAST_TEXT_PROPS}
          style={[
            styles.mainButtonSubText,
            {
              color:
                exploreState === 'locating'
                  ? theme.textSecondary
                  : 'rgba(255, 255, 255, 0.84)',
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
      <View style={[styles.cardHeaderRow, { borderBottomColor: theme.divider }]}>
        <View style={styles.chipsRow}>
          {telemetryChips.map((chip, idx) => (
            <View
              key={`${idx}-${chip}`}
              style={[
                styles.telemetryChip,
                { backgroundColor: theme.pillBg, borderColor: theme.border },
              ]}
            >
              <Text
                {...FAST_TEXT_PROPS}
                style={[styles.telemetryChipText, { color: theme.textSecondary }]}
              >
                {chip}
              </Text>
            </View>
          ))}
        </View>

        {hasExplored && (
          <Pressable
            hitSlop={8}
            style={({ pressed }) => [
              styles.voiceButton,
              {
                backgroundColor: isSpeaking ? theme.speakingBg : theme.pillBg,
                borderColor: isSpeaking ? theme.speakingBorder : theme.border,
                opacity: pressed ? 0.75 : 1,
              },
            ]}
            onPress={handleToggleSpeech}
          >
            <Text
              {...FAST_TEXT_PROPS}
              style={[
                styles.voiceButtonText,
                {
                  color: isSpeaking ? theme.speakingBorder : theme.textPrimary,
                },
              ]}
            >
              {isSpeaking ? '停止語音' : '語音導覽'}
            </Text>
          </Pressable>
        )}
      </View>

      <GuideBanner guideContext={guideContext} theme={theme} />

      <ScrollView
        style={styles.transcriptBox}
        contentContainerStyle={styles.transcriptContent}
        showsVerticalScrollIndicator={false}
      >
        <BulletTranscript transcript={transcript} theme={theme} />
      </ScrollView>
    </View>
  );

  const renderFooter = () => (
    <View style={styles.footerWrap}>
      {updateStatus && (
        <View
          style={[
            styles.updateToast,
            { backgroundColor: theme.cardBg, borderColor: theme.border },
          ]}
        >
          <Text
            {...FAST_TEXT_PROPS}
            style={[styles.updateToastText, { color: theme.textSecondary }]}
            numberOfLines={1}
          >
            {updateStatus.message}
          </Text>
        </View>
      )}
      <Pressable
        hitSlop={10}
        style={({ pressed }) => [
          styles.footerButton,
          { opacity: pressed ? 0.6 : 1 },
        ]}
        onPress={() => handleCheckDataUpdate(true)}
      >
        <Text
          {...FAST_TEXT_PROPS}
          style={[styles.footerText, { color: theme.textSecondary }]}
        >
          v{appConfig.expo.version}
        </Text>
      </Pressable>
    </View>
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
          <View style={styles.landscapeLeft}>{renderStartButton()}</View>
          <View style={styles.landscapeRight}>{renderInfoCard()}</View>
        </View>
      ) : (
        <View style={styles.portraitShell}>
          {renderStartButton()}
          {renderInfoCard()}
        </View>
      )}

      {renderFooter()}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    paddingTop: TOP_SAFE_PADDING,
    paddingBottom: 10,
  },
  portraitShell: {
    flex: 1,
  },
  landscapeShell: {
    flex: 1,
    flexDirection: 'row',
    gap: 16,
  },
  landscapeLeft: {
    width: '34%',
    justifyContent: 'flex-start',
  },
  landscapeRight: {
    flex: 1,
  },
  exploreBtnWrapper: {
    width: '100%',
    marginBottom: 12,
  },
  mainButton: {
    width: '100%',
    borderRadius: 18,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 18,
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.2,
    shadowRadius: 10,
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
    fontFamily: SYSTEM_FONT_MEDIUM,
    fontSize: 18.5,
    fontWeight: '700',
    letterSpacing: 0.2,
    textAlign: 'center',
  },
  mainButtonSubText: {
    fontFamily: SYSTEM_FONT_REGULAR,
    marginTop: 2,
    fontSize: 12,
    fontWeight: '500',
    textAlign: 'center',
  },
  infoPanel: {
    flex: 1,
    borderRadius: 18,
    padding: 16,
    borderWidth: 1,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginBottom: 12,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  chipsRow: {
    flex: 1,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  telemetryChip: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 7,
    borderWidth: StyleSheet.hairlineWidth,
  },
  telemetryChipText: {
    fontFamily: SYSTEM_FONT_MEDIUM,
    fontSize: 11.5,
    fontWeight: '600',
  },
  voiceButton: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 9,
    borderWidth: 1,
  },
  voiceButtonText: {
    fontFamily: SYSTEM_FONT_MEDIUM,
    fontSize: 12,
    fontWeight: '700',
  },
  transcriptBox: {
    flex: 1,
  },
  transcriptContent: {
    paddingBottom: 8,
  },
  footerWrap: {
    marginTop: 8,
    alignItems: 'center',
  },
  updateToast: {
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    marginBottom: 4,
    maxWidth: '100%',
  },
  updateToastText: {
    fontFamily: SYSTEM_FONT_REGULAR,
    fontSize: 11.5,
  },
  footerButton: {
    paddingVertical: 4,
    paddingHorizontal: 12,
  },
  footerText: {
    fontFamily: SYSTEM_FONT_REGULAR,
    fontSize: 12,
  },
});
