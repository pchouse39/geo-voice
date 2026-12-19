import { Capacitor } from "@capacitor/core";
import { Geolocation } from "@capacitor/geolocation";
import type { DbDatabase } from "../types.js";

export interface GpsPositionResult {
  lat: number;
  lng: number;
  accuracyM: number | null;
  speedKmh: number | null;
  source: "gps" | "cached" | "fallback";
}

const DEFAULT_FALLBACK_LAT = 22.9974; // 臺南中西區赤崁樓預設基準點
const DEFAULT_FALLBACK_LNG = 120.2025;

export async function getCurrentGpsPosition(db?: DbDatabase): Promise<GpsPositionResult> {
  if (Capacitor.isNativePlatform()) {
    try {
      let perm = await Geolocation.checkPermissions();
      if (perm.location !== "granted" && perm.coarseLocation !== "granted") {
        perm = await Geolocation.requestPermissions();
      }
      if (perm.location === "granted" || perm.coarseLocation === "granted") {
        const pos = await Geolocation.getCurrentPosition({
          enableHighAccuracy: true,
          timeout: 12000,
          maximumAge: 15000,
        });
        const speedKmh =
          typeof pos.coords.speed === "number" && pos.coords.speed >= 0
            ? Math.round(pos.coords.speed * 3.6)
            : null;
        return {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracyM:
            typeof pos.coords.accuracy === "number"
              ? Math.round(pos.coords.accuracy)
              : null,
          speedKmh,
          source: "gps",
        };
      }
    } catch {
      // 若 GPS 尚未鎖定或未授權，退回最近一次儲存的座標
    }
  } else if (typeof navigator !== "undefined" && navigator.geolocation) {
    try {
      const pos = await new Promise<GeolocationPosition>((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(resolve, reject, {
          enableHighAccuracy: true,
          timeout: 8000,
        });
      });
      return {
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        accuracyM: Math.round(pos.coords.accuracy),
        speedKmh: null,
        source: "gps",
      };
    } catch {
      // fallback below
    }
  }

  if (db) {
    const res = await db.query(
      `SELECT setting_key, setting_value FROM app_settings WHERE setting_key IN ('last_lat', 'last_lng')`
    );
    const map = new Map(
      (res.values ?? []).map((r) => [String(r.setting_key), Number(r.setting_value)])
    );
    const cachedLat = map.get("last_lat");
    const cachedLng = map.get("last_lng");
    if (
      typeof cachedLat === "number" &&
      Number.isFinite(cachedLat) &&
      typeof cachedLng === "number" &&
      Number.isFinite(cachedLng)
    ) {
      return {
        lat: cachedLat,
        lng: cachedLng,
        accuracyM: null,
        speedKmh: null,
        source: "cached",
      };
    }
  }

  return {
    lat: DEFAULT_FALLBACK_LAT,
    lng: DEFAULT_FALLBACK_LNG,
    accuracyM: null,
    speedKmh: null,
    source: "fallback",
  };
}
