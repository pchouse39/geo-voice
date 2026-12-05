import * as Haptics from 'expo-haptics';
import * as Linking from 'expo-linking';
import * as Location from 'expo-location';
import { StatusBar } from 'expo-status-bar';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Animated,
  Dimensions,
  Easing,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { generateNarrationScript } from './services/geminiService';
import {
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

const BUTTON_SIZE = Math.round(Dimensions.get('window').width * 0.65);

export default function App() {
  const [mode, setMode] = useState<ExploreMode>('culture');
  const [walkieState, setWalkieState] = useState<WalkieState>('idle');
  const [areaName, setAreaName] = useState<string>('尚未定位');
  const [sensorStatus, setSensorStatus] = useState<string>('待機中');
  const [storyLayer, setStoryLayer] = useState<StoryLayer>(1);
  const [transcript, setTranscript] = useState<string>(
    '按下中央按鈕，即時探索身邊的文史故事與生活圈資訊。'
  );
  const [dbVersion, setDbVersion] = useState<CommunityVersionInfo>(
    getCommunityVersionInfo()
  );
  const [isSyncingDb, setIsSyncingDb] = useState<boolean>(false);

  const modeRef = useRef<ExploreMode>(mode);
  const walkieStateRef = useRef<WalkieState>(walkieState);
  const pulseAnim = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);

  useEffect(() => {
    walkieStateRef.current = walkieState;
  }, [walkieState]);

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
      env.sensor.accuracyM !== null ? `精度 ±${env.sensor.accuracyM}m` : '精度未知';
    const heading = env.sensor.canUseDirectionalLock
      ? `方位 ${env.sensor.headingDeg}°（±40°鎖定）`
      : '全向模式（羅盤降級）';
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
        setTranscript('請至系統設定開啟定位權限，才能探索周邊資訊。');
        setWalkieState('idle');
        return;
      }

      // 背景更新 150m 地理圍欄（非阻塞）
      const env = await getSpatialEnvironment();
      setAreaName(env.address.displayName || '定位區域');
      setSensorStatus(formatSensorSummary(env));

      syncGeofencesForPosition(env.sensor.lat, env.sensor.lng).catch(() => {});

      const activeMode = modeRef.current;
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
      setTranscript(`無法完成導覽：${message}`);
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

      // 冷啟動 Deep Link 檢查 (geovoice://narrate)
      const initialUrl = await Linking.getInitialURL();
      if (
        mounted &&
        initialUrl &&
        initialUrl.startsWith(SPATIAL_CONFIG.NARRATE_DEEP_LINK)
      ) {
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
    };
  }, [startNarrationFlow]);

  const handleResetMemory = async () => {
    await clearAllMemory();
    setStoryLayer(1);
    setTranscript('已重置 24 小時內的探索記憶，下次將從第 1 層故事開始。');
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

  const buttonLabel =
    walkieState === 'idle'
      ? '探索附近'
      : walkieState === 'locating'
        ? '正在觀察周圍...'
        : '正在解說\n（點擊停止）';

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar style="light" />

      {/* 頂部分段切換按鈕 */}
      <View style={styles.modeSwitchContainer}>
        <Pressable
          style={[
            styles.modeButton,
            mode === 'culture' && styles.modeButtonActive,
          ]}
          onPress={() => setMode('culture')}
        >
          <Text
            style={[
              styles.modeButtonText,
              mode === 'culture' && styles.modeButtonTextActive,
            ]}
          >
            🏛️ 文史景點
          </Text>
        </Pressable>

        <Pressable
          style={[
            styles.modeButton,
            mode === 'community' && styles.modeButtonActive,
          ]}
          onPress={() => setMode('community')}
        >
          <Text
            style={[
              styles.modeButtonText,
              mode === 'community' && styles.modeButtonTextActive,
            ]}
          >
            🏙️ 建案與生活圈
          </Text>
        </Pressable>
      </View>

      {/* 中央呼吸燈圓形對講機大按鈕 */}
      <View style={styles.centerStage}>
        <Animated.View
          style={[
            styles.pulseRing,
            {
              transform: [{ scale: pulseAnim }],
              borderColor:
                walkieState === 'speaking'
                  ? '#10B981'
                  : walkieState === 'locating'
                    ? '#F59E0B'
                    : '#3B82F6',
            },
          ]}
        >
          <Pressable
            style={[
              styles.mainButton,
              walkieState === 'speaking' && styles.mainButtonSpeaking,
              walkieState === 'locating' && styles.mainButtonLocating,
            ]}
            onPress={() => startNarrationFlow(false)}
          >
            <Text style={styles.mainButtonText}>{buttonLabel}</Text>
          </Pressable>
        </Animated.View>
      </View>

      {/* 下方狀態、記憶層級與逐字稿 */}
      <View style={styles.infoPanel}>
        <Text style={styles.areaTitle} numberOfLines={1}>
          {areaName}
        </Text>
        <Text style={styles.sensorText}>{sensorStatus}</Text>

        <View style={styles.memoryRow}>
          <View style={styles.layerBadge}>
            <Text style={styles.layerBadgeText}>
              故事接力第 {storyLayer} 層
            </Text>
          </View>
          <Pressable style={styles.resetButton} onPress={handleResetMemory}>
            <Text style={styles.resetButtonText}>重置記憶</Text>
          </Pressable>
        </View>

        <ScrollView
          style={styles.transcriptBox}
          contentContainerStyle={styles.transcriptContent}
        >
          <Text style={styles.transcriptText}>{transcript}</Text>
        </ScrollView>
      </View>

      {/* 最底部資料庫版本與檢查更新 */}
      <Pressable style={styles.footerButton} onPress={handleManualDbSync}>
        <Text style={styles.footerText}>
          建案資料庫 v{dbVersion.version}（{dbVersion.count} 筆） ｜{' '}
          {isSyncingDb ? '檢查更新中...' : '🔄 檢查更新'}
        </Text>
      </Pressable>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0B0F19',
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 16,
  },
  modeSwitchContainer: {
    flexDirection: 'row',
    backgroundColor: '#151C2C',
    borderRadius: 14,
    padding: 4,
    marginTop: 8,
  },
  modeButton: {
    flex: 1,
    paddingVertical: 11,
    borderRadius: 11,
    alignItems: 'center',
  },
  modeButtonActive: {
    backgroundColor: '#2563EB',
  },
  modeButtonText: {
    color: '#94A3B8',
    fontSize: 14,
    fontWeight: '600',
  },
  modeButtonTextActive: {
    color: '#FFFFFF',
  },
  centerStage: {
    alignItems: 'center',
    justifyContent: 'center',
    marginVertical: 24,
  },
  pulseRing: {
    width: BUTTON_SIZE + 18,
    height: BUTTON_SIZE + 18,
    borderRadius: (BUTTON_SIZE + 18) / 2,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(59, 130, 246, 0.06)',
  },
  mainButton: {
    width: BUTTON_SIZE,
    height: BUTTON_SIZE,
    borderRadius: BUTTON_SIZE / 2,
    backgroundColor: '#1E293B',
    borderWidth: 2,
    borderColor: '#3B82F6',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  mainButtonLocating: {
    backgroundColor: '#292014',
    borderColor: '#F59E0B',
  },
  mainButtonSpeaking: {
    backgroundColor: '#0F2922',
    borderColor: '#10B981',
  },
  mainButtonText: {
    color: '#F8FAFC',
    fontSize: 22,
    fontWeight: '700',
    textAlign: 'center',
    lineHeight: 30,
  },
  infoPanel: {
    flex: 1,
    backgroundColor: '#111827',
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: '#1F2937',
  },
  areaTitle: {
    color: '#F8FAFC',
    fontSize: 18,
    fontWeight: '700',
    marginBottom: 4,
  },
  sensorText: {
    color: '#94A3B8',
    fontSize: 12,
    marginBottom: 12,
  },
  memoryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
  },
  layerBadge: {
    backgroundColor: '#1E293B',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#334155',
  },
  layerBadgeText: {
    color: '#93C5FD',
    fontSize: 12,
    fontWeight: '600',
  },
  resetButton: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
    backgroundColor: '#1F2937',
  },
  resetButtonText: {
    color: '#CBD5E1',
    fontSize: 12,
  },
  transcriptBox: {
    flex: 1,
  },
  transcriptContent: {
    paddingBottom: 8,
  },
  transcriptText: {
    color: '#E2E8F0',
    fontSize: 15,
    lineHeight: 23,
  },
  footerButton: {
    marginTop: 12,
    alignItems: 'center',
    paddingVertical: 6,
  },
  footerText: {
    color: '#64748B',
    fontSize: 12,
  },
});
