export type PlaceCategory =
  | "culture"
  | "park"
  | "market"
  | "transit"
  | "hospital"
  | "fuel"
  | "convenience";

export interface PlaceRecord {
  id?: number;
  place_key: string;
  name: string;
  branch?: string;
  category: PlaceCategory;
  city: string;
  district: string;
  address: string;
  summary: string;
  lat: number;
  lng: number;
  source: string;
  updated_at: string;
  distanceM?: number;
}

export interface TownshipRecord {
  city: string;
  district: string;
  lat: number;
  lng: number;
  distanceM?: number;
}

export interface BookmarkRecord {
  id?: number;
  place_key: string;
  place_name: string;
  branch?: string;
  category: PlaceCategory;
  city: string;
  district: string;
  address?: string;
  lat: number;
  lng: number;
  note: string;
  visited_at: string;
  created_at: string;
}

export interface GuideSummary {
  areaLabel: string;
  districtVibe: string;
  atmosphereTone: "heritage" | "vibrant" | "calm";
  walkBadge: string;
  calendarLabel: string;
  bullets: string[];
  ttsScript: string;
  nearestCulture: PlaceRecord | null;
  nearestSupply: PlaceRecord | null;
}

export type AutoSyncMode = "wifi" | "always" | "off";
export type ThemeMode = "auto" | "light" | "dark";

export interface UpdateProgress {
  phase: "idle" | "checking" | "downloading" | "importing" | "updated" | "up_to_date" | "error";
  source: "static_cdn" | "overpass_local";
  message: string;
  added?: number;
  version?: string;
}

export interface DataManifest {
  version: string;
  updatedAt: string;
  attractionsCount: number;
  poisCount: number;
}

export interface DbQueryResult {
  values?: Record<string, unknown>[];
}

export interface DbRunResult {
  changes?: {
    changes?: number;
    lastId?: number;
  };
}

export interface DbDatabase {
  execute(sql: string): Promise<void>;
  run(sql: string, values?: unknown[]): Promise<DbRunResult>;
  query(sql: string, values?: unknown[]): Promise<DbQueryResult>;
}
