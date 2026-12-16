import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DataVersionInfo } from '../dataUpdateService';

const storageMap = new Map<string, string>();
const setOfflineAttractionsMock = vi.fn();
const setOfflinePoisMock = vi.fn();
const scheduleNotificationMock = vi.fn(async () => 'notif-id');

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async (key: string) => storageMap.get(key) ?? null),
    setItem: vi.fn(async (key: string, val: string) => {
      storageMap.set(key, val);
    }),
    multiSet: vi.fn(async (pairs: Array<[string, string]>) => {
      for (const [k, v] of pairs) storageMap.set(k, v);
    }),
    multiGet: vi.fn(async (keys: string[]) =>
      keys.map((k) => [k, storageMap.get(k) ?? null] as [string, string | null])
    ),
  },
}));

vi.mock('expo-notifications', () => ({
  AndroidImportance: { DEFAULT: 3 },
  setNotificationChannelAsync: vi.fn(async () => undefined),
  scheduleNotificationAsync: scheduleNotificationMock,
}));

vi.mock('react-native', () => ({
  Platform: { OS: 'android' },
}));

vi.mock('../localAttractionService', () => ({
  setOfflineAttractions: setOfflineAttractionsMock,
}));

vi.mock('../localPoiService', () => ({
  setOfflinePois: setOfflinePoisMock,
}));

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function loadDataUpdateService(bundledVer: DataVersionInfo) {
  vi.resetModules();
  vi.doMock('../../assets/data/data_version.json', () => ({
    default: bundledVer,
  }));
  return import('../dataUpdateService');
}

describe('dataUpdateService', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    storageMap.clear();
    setOfflineAttractionsMock.mockClear();
    setOfflinePoisMock.mockClear();
    scheduleNotificationMock.mockClear();
    globalThis.fetch = vi.fn() as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.clearAllMocks();
  });

  it('compares dot-separated versions numerically', async () => {
    const mod = await loadDataUpdateService({
      version: '2026.12.16',
      updatedAt: '2026-12-16T00:00:00Z',
      attractionsCount: 100,
      poisCount: 50,
    });

    expect(mod.compareDataVersions('2026.12.16', '2026.12.16')).toBe(0);
    expect(mod.compareDataVersions('2026.12.16.1', '2026.12.16')).toBe(1);
    expect(mod.compareDataVersions('2026.12.16.10', '2026.12.16.2')).toBe(1);
    expect(mod.compareDataVersions('2027.01.01', '2026.12.31')).toBe(1);
  });

  it('reports up_to_date without downloading payloads when remote version is not newer', async () => {
    const mod = await loadDataUpdateService({
      version: '2026.12.16',
      updatedAt: '2026-12-16T00:00:00Z',
      attractionsCount: 30121,
      poisCount: 16813,
    });

    const fetchMock = vi.fn(async () =>
      makeJsonResponse({
        version: '2026.12.16',
        updatedAt: '2026-12-16T00:00:00Z',
        attractionsCount: 30121,
        poisCount: 16813,
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const phases: string[] = [];
    const status = await mod.checkAndSyncOfflineDatabases({
      onStatus: (s) => phases.push(s.phase),
      notifyOnUpToDate: true,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(phases).toEqual(['checking', 'up_to_date']);
    expect(status.phase).toBe('up_to_date');
    expect(scheduleNotificationMock).toHaveBeenCalledTimes(1);
  });

  it('downloads chunked updates, refreshes memory stores, and sends notification', async () => {
    const mod = await loadDataUpdateService({
      version: '2026.12.16',
      updatedAt: '2026-12-16T00:00:00Z',
      attractionsCount: 1,
      poisCount: 1,
    });

    const remoteVer: DataVersionInfo = {
      version: '2027.01.15',
      updatedAt: '2027-01-15T03:00:00Z',
      attractionsCount: 2,
      poisCount: 1,
    };
    const remoteAttr = [
      { n: '赤崁樓', c: 'culture', lat: 22.997, lng: 120.202 },
      { n: '安平古堡', c: 'culture', lat: 23.001, lng: 120.16 },
    ];
    const remotePoi = [{ n: '7-ELEVEN', c: 'market', lat: 22.99, lng: 120.2 }];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/data_version.json')) return makeJsonResponse(remoteVer);
      if (url.endsWith('/attractions.json')) return makeJsonResponse(remoteAttr);
      if (url.endsWith('/pois.json')) return makeJsonResponse(remotePoi);
      return new Response('Not Found', { status: 404 });
    }) as unknown as typeof fetch;

    const phases: string[] = [];
    const result = await mod.checkAndSyncOfflineDatabases({
      onStatus: (s) => phases.push(s.phase),
      notifyOnUpdate: true,
    });

    expect(phases).toEqual(['checking', 'downloading', 'updated']);
    expect(result.phase).toBe('updated');
    expect(result.versionInfo.version).toBe('2027.01.15');
    expect(setOfflineAttractionsMock).toHaveBeenCalledWith(remoteAttr);
    expect(setOfflinePoisMock).toHaveBeenCalledWith(remotePoi);
    expect(scheduleNotificationMock).toHaveBeenCalledTimes(1);

    // Reload module to verify chunked AsyncStorage hydration on startup
    setOfflineAttractionsMock.mockClear();
    setOfflinePoisMock.mockClear();
    const reloaded = await loadDataUpdateService({
      version: '2026.12.16',
      updatedAt: '2026-12-16T00:00:00Z',
      attractionsCount: 1,
      poisCount: 1,
    });
    const hydratedVer = await reloaded.initOfflineDataStore();
    expect(hydratedVer.version).toBe('2027.01.15');
    expect(setOfflineAttractionsMock).toHaveBeenCalledWith(remoteAttr);
    expect(setOfflinePoisMock).toHaveBeenCalledWith(remotePoi);
  });

  it('returns error status gracefully on network failure', async () => {
    const mod = await loadDataUpdateService({
      version: '2026.12.16',
      updatedAt: '2026-12-16T00:00:00Z',
      attractionsCount: 30121,
      poisCount: 16813,
    });

    globalThis.fetch = vi
      .fn()
      .mockRejectedValue(new Error('Network offline')) as unknown as typeof fetch;

    const status = await mod.checkAndSyncOfflineDatabases();
    expect(status.phase).toBe('error');
    expect(status.message).toContain('2026.12.16');
  });
});
