import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Haptics from 'expo-haptics';
import * as Linking from 'expo-linking';
import * as Location from 'expo-location';
import { StatusBar } from 'expo-status-bar';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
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
import {
  clearAllMemory,
  getMemoryContext,
  saveNarrationRecord,
} from './services/memoryService';
import {
  ExploreMode,
  SPATIAL_CONFIG,
  StoryLayer,
} from './services/spatialConfig';
import { speakNarration, stopNarration } from './services/speechService';

type WalkieState = 'idle' | 'locating' | 'speaking';
type ThemePreference = 'auto' | 'light' | 'dark';
type FontScaleLevel = 1.0 | 1.2 | 1.4;

const THEME_PREF_KEY = '@geovoice/theme_pref_v1';
const FONT_SCALE_KEY = '@geovoice/font_scale_v1';
const FONT_STEPS: FontScaleLevel[] = [1.0, 1.2, 1.4];

const TOP_SAFE_PADDING =
  Platform.OS === 'android' ? (RNStatusBar.currentHeight ?? 24) + 14 : 14;

interface ThemeTokens {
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

const DARK_THEME: ThemeTokens = {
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

const LIGHT_THEME: ThemeTokens = {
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

export default function App() {
  const { width, height } = useWindowDimensions();
  const systemScheme = useColorScheme();
  const isLandscape = width > height && width >= 560;

  const buttonSize = isLandscape
    ? Math.min(Math.round(height * 0.42), Math.round(width * 0.24), 156)
    : Math.min(Math.round(width * 0.42), Math.round(height * 0.23), 172);

  const [walkieState, setWalkieState] = useState<WalkieState>('idle');
  const [areaName, setAreaName] = useState<string>('尚未定位');
  const [sensorStatus, setSensorStatus] = useState<string>('待機中');
  const [storyLayer, setStoryLayer] = useState<StoryLayer>(1);
  const [transcript, setTranscript] = useState<string>(
    '按下中央按鈕，即時取得周圍載客熱點、時段客群與社區情報。'
  );
  const [dbVersion, setDbVersion] = useState<CommunityVersionInfo>(
    getCommunityVersionInfo()
  );
  const [isSyncingDb, setIsSyncingDb] = useState<boolean>(false);
  const [themePref, setThemePref] = useState<ThemePreference>('auto');
  const [fontScale, setFontScale] = useState<FontScaleLevel>(1.0);

  const theme = useMemo<ThemeTokens>(() => {
    const resolvedDark =
      themePref === 'dark' ||
      (themePref === 'auto' && systemScheme !== 'light');
    return resolvedDark ? DARK_THEME : LIGHT_THEME;
  }, [themePref, systemScheme]);

  const walkieStateRef = useRef<WalkieState>(walkieState);
  const pulseAnim = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    walkieStateRef.current = walkieState;
  }, [walkieState]);

  // 載入使用者的日夜風格與字體縮放偏好
  useEffect(() => {
    Promise.all([
      AsyncStorage.getItem(THEME_PREF_KEY),
      AsyncStorage.getItem(FONT_SCALE_KEY),
    ])
      .then(([savedTheme, savedScale]) => {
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
      })
      .catch(() => {});
  }, []);

  // 呼吸燈動畫
  useEffect(() => {
    const duration =
      walkieState === 'locating'
        ? 750
        : walkieState === 'speaking'
          ? 1000
          : 2200;
    const minScale = walkieState === 'idle' ? 0.97 : 0.94;
    const maxScale = walkieState === 'idle' ? 1.03 : 1.06;

    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, {
          toValue: maxScale,
          duration,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(pulseAnim, {
          toValue: minScale,
          duration,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [pulseAnim, walkieState]);

  const formatSensorSummary = (env: SpatialEnvironmentData): string => {
    const acc =
      env.sensor.accuracyM !== null
        ? `精度 ±${env.sensor.accuracyM}m`
        : '精度未知';
    const heading =
      env.sensor.headingDeg !== null
        ? `方位 ${env.sensor.headingDeg}°（周圍 250m）`
        : '周圍 250m（無羅盤）';
    const speed = `${env.sensor.filteredSpeedKmh} km/h`;
    const cache = env.cacheHit ? '快取命中' : '即時圖資';
    return `${acc} ｜ ${heading} ｜ ${speed} ｜ ${cache}`;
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
        setSensorStatus('定位權限未授權');
        setTranscript('請至系統設定開啟定位權限，才能探索周邊情報。');
        setWalkieState('idle');
        return;
      }

      const env = await getSpatialEnvironment();
      setAreaName(env.address.displayName || '定位區域');
      setSensorStatus(formatSensorSummary(env));

      syncGeofencesForPosition(env.sensor.lat, env.sensor.lng).catch(() => {});

      const activeMode: ExploreMode = 'unified';
      const [communities, memory] = await Promise.all([
        findNearbyCommunities(
          env.sensor.lat,
          env.sensor.lng,
          env.sensor.headingDeg,
          env.sensor.canUseDirectionalLock,
          env.osmBuildings
        ),
        getMemoryContext(env.sensor.lat, env.sensor.lng, activeMode),
      ]);

      setStoryLayer(memory.storyLayer);

      const narration = await generateNarrationScript(
        activeMode,
        env,
        communities,
        memory
      );

      setTranscript(narration.script);
      await saveNarrationRecord({
        lat: env.sensor.lat,
        lng: env.sensor.lng,
        mode: activeMode,
        storyLayer: memory.storyLayer,
        district: env.address.district || env.address.displayName,
        landmarks: narration.referencedLandmarks,
        script: narration.script,
      });

      setWalkieState('speaking');
      await speakNarration(narration.script, {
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

  // 初始化權限、社群資料庫熱更新、Deep Link 與地理圍欄通知監聽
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

  const handleResetMemory = async () => {
    await clearAllMemory();
    setStoryLayer(1);
    setTranscript('已重置 24 小時內的情報記憶，下次將從第 1 層情報開始。');
    try {
      await Haptics.selectionAsync();
    } catch {
      // ignore
    }
  };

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

  const buttonLabel =
    walkieState === 'idle'
      ? '探索情報'
      : walkieState === 'locating'
        ? '掃描周圍...'
        : '播報中\n（點擊停止）';

  const horizontalPadding = width >= 700 ? 32 : 20;

  const renderDisplayToolbar = () => (
    <View style={styles.toolbarRow}>
      <Pressable
        style={[
          styles.toolbarPill,
          { backgroundColor: theme.pillBg, borderColor: theme.border },
        ]}
        onPress={handleCycleTheme}
      >
        <Text style={[styles.toolbarText, { color: theme.textPrimary }]}>
          風格：{themeLabel}
        </Text>
      </Pressable>

      <View style={styles.fontControls}>
        <Pressable
          style={[
            styles.fontStepBtn,
            { backgroundColor: theme.pillBg, borderColor: theme.border },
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
          style={[
            styles.fontStepBtn,
            { backgroundColor: theme.pillBg, borderColor: theme.border },
          ]}
          onPress={() => handleStepFont(1)}
        >
          <Text style={[styles.toolbarText, { color: theme.textPrimary }]}>
            A+
          </Text>
        </Pressable>
      </View>
    </View>
  );

  const renderCenterButton = () => (
    <View
      style={[
        styles.centerStage,
        isLandscape ? styles.centerStageLandscape : styles.centerStagePortrait,
      ]}
    >
      <Animated.View
        style={[
          styles.pulseRing,
          {
            width: buttonSize + 16,
            height: buttonSize + 16,
            borderRadius: (buttonSize + 16) / 2,
            transform: [{ scale: pulseAnim }],
            borderColor:
              walkieState === 'speaking'
                ? theme.speakingRing
                : walkieState === 'locating'
                  ? theme.locatingRing
                  : theme.idleRing,
          },
        ]}
      >
        <Pressable
          style={[
            styles.mainButton,
            {
              width: buttonSize,
              height: buttonSize,
              borderRadius: buttonSize / 2,
              backgroundColor:
                walkieState === 'speaking'
                  ? theme.speakingBg
                  : walkieState === 'locating'
                    ? theme.locatingBg
                    : theme.cardBg,
              borderColor:
                walkieState === 'speaking'
                  ? theme.speakingBorder
                  : walkieState === 'locating'
                    ? theme.locatingBorder
                    : theme.accent,
            },
          ]}
          onPress={() => startNarrationFlow(false)}
        >
          <Text
            style={[
              styles.mainButtonText,
              {
                color: theme.textPrimary,
                fontSize: Math.round(17 * Math.min(fontScale, 1.2)),
                lineHeight: Math.round(24 * Math.min(fontScale, 1.2)),
              },
            ]}
          >
            {buttonLabel}
          </Text>
        </Pressable>
      </Animated.View>
    </View>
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
            fontSize: Math.round(18 * fontScale),
          },
        ]}
        numberOfLines={2}
      >
        {areaName}
      </Text>
      <Text
        style={[
          styles.sensorText,
          {
            color: theme.textSecondary,
            fontSize: Math.round(12 * fontScale),
            lineHeight: Math.round(18 * fontScale),
          },
        ]}
      >
        {sensorStatus}
      </Text>

      <View
        style={[styles.memoryRow, { borderBottomColor: theme.divider }]}
      >
        <View style={[styles.layerBadge, { backgroundColor: theme.badgeBg }]}>
          <Text
            style={[
              styles.layerBadgeText,
              {
                color: theme.badgeText,
                fontSize: Math.round(12 * Math.min(fontScale, 1.2)),
              },
            ]}
          >
            情報接力第 {storyLayer} 層
          </Text>
        </View>
        <Pressable
          style={[styles.resetButton, { backgroundColor: theme.pillBg }]}
          onPress={handleResetMemory}
        >
          <Text
            style={[
              styles.resetButtonText,
              {
                color: theme.textPrimary,
                fontSize: Math.round(12 * Math.min(fontScale, 1.2)),
              },
            ]}
          >
            重置記憶
          </Text>
        </Pressable>
      </View>

      <ScrollView
        style={styles.transcriptBox}
        contentContainerStyle={styles.transcriptContent}
      >
        <Text
          style={[
            styles.transcriptText,
            {
              color: theme.transcriptText,
              fontSize: Math.round(15.5 * fontScale),
              lineHeight: Math.round(24 * fontScale),
            },
          ]}
        >
          {transcript}
        </Text>
      </ScrollView>
    </View>
  );

  const renderFooter = () => (
    <Pressable style={styles.footerButton} onPress={handleManualDbSync}>
      <Text
        style={[
          styles.footerText,
          {
            color: theme.textSecondary,
            fontSize: Math.round(12 * Math.min(fontScale, 1.2)),
          },
        ]}
      >
        建案資料庫 v{dbVersion.version}（{dbVersion.count} 筆） ｜{' '}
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
            {renderCenterButton()}
          </View>
          <View style={styles.landscapeRight}>
            {renderInfoCard()}
            {renderFooter()}
          </View>
        </View>
      ) : (
        <View style={styles.portraitShell}>
          {renderDisplayToolbar()}
          {renderCenterButton()}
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
    width: '42%',
    justifyContent: 'space-between',
  },
  landscapeRight: {
    flex: 1,
  },
  toolbarRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 10,
  },
  toolbarPill: {
    paddingHorizontal: 12,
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
    gap: 6,
  },
  fontStepBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
  },
  fontScaleBadge: {
    fontSize: 12,
    fontWeight: '600',
    minWidth: 32,
    textAlign: 'center',
  },
  centerStage: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  centerStagePortrait: {
    marginVertical: 18,
  },
  centerStageLandscape: {
    flex: 1,
  },
  pulseRing: {
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  mainButton: {
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
  },
  mainButtonText: {
    fontWeight: '600',
    letterSpacing: 0.4,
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
    marginBottom: 4,
  },
  sensorText: {
    marginBottom: 12,
  },
  memoryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  layerBadge: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
  },
  layerBadgeText: {
    fontWeight: '600',
  },
  resetButton: {
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 8,
  },
  resetButtonText: {
    fontWeight: '500',
  },
  transcriptBox: {
    flex: 1,
  },
  transcriptContent: {
    paddingBottom: 10,
  },
  transcriptText: {},
  footerButton: {
    marginTop: 10,
    alignItems: 'center',
    paddingVertical: 6,
  },
  footerText: {},
});
