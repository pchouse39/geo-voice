import type {
  BookmarkRecord,
  DbDatabase,
  DbQueryResult,
  DbRunResult,
  PlaceCategory,
  PlaceRecord,
  TownshipRecord,
} from "../types.js";

function unescapeLikePattern(raw: string): string {
  return raw.replace(/^%|%$/g, "").replace(/\\([\\%_])/g, "$1").toLowerCase();
}

/**
 * 供瀏覽器預覽與 Vitest 單元測試使用之記憶體資料庫替身。
 * 支援批次 UPSERT（保留既有非空 address / summary）、ESCAPE LIKE 查詢與近似距離排序。
 */
export class MemoryGeoDb implements DbDatabase {
  public places: PlaceRecord[] = [];
  public townships: TownshipRecord[] = [];
  public bookmarks: BookmarkRecord[] = [];
  public settings = new Map<string, { value: string; updatedAt: string }>();
  private nextId = 1;

  async execute(_sql: string): Promise<void> {
    // No-op in memory mock
  }

  async run(sql: string, values: unknown[] = []): Promise<DbRunResult> {
    const upper = sql.trim().toUpperCase();
    if (upper.startsWith("INSERT OR REPLACE INTO PLACES") || upper.startsWith("INSERT INTO PLACES")) {
      const preserveNonEmpty = upper.includes("ON CONFLICT");
      const hasBranchCol = upper.includes("BRANCH");
      const stride = hasBranchCol ? 12 : 11;
      let count = 0;
      for (let i = 0; i + (stride - 1) < values.length; i += stride) {
        const place_key = String(values[i]);
        const name = String(values[i + 1]);
        const branch = hasBranchCol ? String(values[i + 2]) : "";
        const offset = hasBranchCol ? 1 : 0;
        const category = String(values[i + 2 + offset]) as PlaceCategory;
        const city = String(values[i + 3 + offset]);
        const district = String(values[i + 4 + offset]);
        const address = String(values[i + 5 + offset]);
        const summary = String(values[i + 6 + offset]);
        const lat = Number(values[i + 7 + offset]);
        const lng = Number(values[i + 8 + offset]);
        const source = String(values[i + 9 + offset]);
        const updated_at = String(values[i + 10 + offset]);

        const existingIdx = this.places.findIndex((p) => p.place_key === place_key);
        const existing = existingIdx >= 0 ? this.places[existingIdx] : null;
        const rec: PlaceRecord = {
          id: existing ? existing.id : this.nextId++,
          place_key,
          name,
          branch: preserveNonEmpty && !branch && existing ? (existing.branch ?? "") : branch,
          category,
          city: preserveNonEmpty && !city && existing ? existing.city : city,
          district: preserveNonEmpty && !district && existing ? existing.district : district,
          address: preserveNonEmpty && !address && existing ? existing.address : address,
          summary: preserveNonEmpty && !summary && existing ? existing.summary : summary,
          lat,
          lng,
          source,
          updated_at,
        };
        if (existingIdx >= 0) this.places[existingIdx] = rec;
        else this.places.push(rec);
        count += 1;
      }
      return { changes: { changes: count } };
    }

    if (upper.startsWith("INSERT INTO TOWNSHIPS")) {
      const [city, district, lat, lng] = values as [string, string, number, number];
      this.townships.push({ city, district, lat: Number(lat), lng: Number(lng) });
      return { changes: { changes: 1 } };
    }

    if (upper.startsWith("INSERT OR REPLACE INTO USER_BOOKMARKS")) {
      const hasExtended = upper.includes("BRANCH") && upper.includes("ADDRESS");
      let rec: BookmarkRecord;
      if (hasExtended) {
        const [
          place_key,
          place_name,
          branch,
          category,
          city,
          district,
          address,
          lat,
          lng,
          note,
          visited_at,
          created_at,
        ] = values as [
          string,
          string,
          string,
          PlaceCategory,
          string,
          string,
          string,
          number,
          number,
          string,
          string,
          string,
        ];
        const existingIdx = this.bookmarks.findIndex((b) => b.place_key === place_key);
        rec = {
          id: existingIdx >= 0 ? this.bookmarks[existingIdx].id : this.nextId++,
          place_key,
          place_name,
          branch,
          category,
          city,
          district,
          address,
          lat: Number(lat),
          lng: Number(lng),
          note,
          visited_at,
          created_at,
        };
        if (existingIdx >= 0) this.bookmarks[existingIdx] = rec;
        else this.bookmarks.push(rec);
      } else {
        const [place_key, place_name, category, city, district, lat, lng, note, visited_at, created_at] =
          values as [string, string, PlaceCategory, string, string, number, number, string, string, string];
        const existingIdx = this.bookmarks.findIndex((b) => b.place_key === place_key);
        rec = {
          id: existingIdx >= 0 ? this.bookmarks[existingIdx].id : this.nextId++,
          place_key,
          place_name,
          branch: "",
          category,
          city,
          district,
          address: "",
          lat: Number(lat),
          lng: Number(lng),
          note,
          visited_at,
          created_at,
        };
        if (existingIdx >= 0) this.bookmarks[existingIdx] = rec;
        else this.bookmarks.push(rec);
      }
      return { changes: { changes: 1, lastId: rec.id } };
    }

    if (upper.startsWith("DELETE FROM USER_BOOKMARKS WHERE PLACE_KEY")) {
      const key = String(values[0]);
      const before = this.bookmarks.length;
      this.bookmarks = this.bookmarks.filter((b) => b.place_key !== key);
      return { changes: { changes: before - this.bookmarks.length } };
    }

    if (upper.startsWith("UPDATE USER_BOOKMARKS SET NOTE")) {
      const [note, key] = values as [string, string];
      const target = this.bookmarks.find((b) => b.place_key === key);
      if (target) target.note = note;
      return { changes: { changes: target ? 1 : 0 } };
    }

    if (upper.startsWith("INSERT OR REPLACE INTO APP_SETTINGS")) {
      const [k, v, u] = values as [string, string, string];
      this.settings.set(k, { value: v, updatedAt: u });
      return { changes: { changes: 1 } };
    }

    return { changes: { changes: 0 } };
  }

  async query(sql: string, values: unknown[] = []): Promise<DbQueryResult> {
    const upper = sql.trim().toUpperCase();

    if (upper.startsWith("PRAGMA TABLE_INFO(PLACES)")) {
      return {
        values: [
          { name: "id" },
          { name: "place_key" },
          { name: "name" },
          { name: "branch" },
          { name: "category" },
          { name: "city" },
          { name: "district" },
          { name: "address" },
          { name: "summary" },
          { name: "lat" },
          { name: "lng" },
          { name: "source" },
          { name: "updated_at" },
        ],
      };
    }

    if (upper.startsWith("PRAGMA TABLE_INFO(USER_BOOKMARKS)")) {
      return {
        values: [
          { name: "id" },
          { name: "place_key" },
          { name: "place_name" },
          { name: "branch" },
          { name: "category" },
          { name: "city" },
          { name: "district" },
          { name: "address" },
          { name: "lat" },
          { name: "lng" },
          { name: "note" },
          { name: "visited_at" },
          { name: "created_at" },
        ],
      };
    }

    if (upper.includes("FROM TOWNSHIPS")) {
      return { values: this.townships.map((t) => ({ ...t })) };
    }

    if (upper.includes("FROM APP_SETTINGS")) {
      if (upper.includes("WHERE SETTING_KEY = ?")) {
        const item = this.settings.get(String(values[0]));
        return {
          values: item
            ? [{ setting_key: values[0], setting_value: item.value, updated_at: item.updatedAt }]
            : [],
        };
      }
      if (upper.includes("IN (")) {
        const keys = new Set(values.map(String));
        return {
          values: [...this.settings.entries()]
            .filter(([k]) => keys.has(k))
            .map(([k, v]) => ({ setting_key: k, setting_value: v.value, updated_at: v.updatedAt })),
        };
      }
      return {
        values: [...this.settings.entries()].map(([k, v]) => ({
          setting_key: k,
          setting_value: v.value,
          updated_at: v.updatedAt,
        })),
      };
    }

    if (upper.includes("FROM USER_BOOKMARKS")) {
      if (upper.includes("COUNT(*) AS CNT")) {
        return { values: [{ cnt: this.bookmarks.length }] };
      }
      if (upper.includes("WHERE PLACE_KEY = ?")) {
        const hit = this.bookmarks.some((b) => b.place_key === String(values[0]));
        return { values: hit ? [{ hit: 1 }] : [] };
      }
      const sorted = [...this.bookmarks].sort((a, b) =>
        b.created_at.localeCompare(a.created_at)
      );
      return { values: sorted.map((b) => ({ ...b })) };
    }

    if (upper.includes("COUNT(*) AS CNT FROM PLACES")) {
      return { values: [{ cnt: this.places.length }] };
    }

    if (upper.includes("COUNT(*) AS TOTAL") && upper.includes("FROM PLACES")) {
      const counts = new Map<string, number>();
      for (const p of this.places) {
        counts.set(p.category, (counts.get(p.category) ?? 0) + 1);
      }
      return {
        values: [...counts.entries()].map(([category, total]) => ({ category, total })),
      };
    }

    if (upper.includes("FROM PLACES")) {
      let filtered = [...this.places];
      let argIdx = 0;

      if (upper.includes("LAT BETWEEN ? AND ? AND LNG BETWEEN ? AND ?")) {
        const minLat = Number(values[argIdx++]);
        const maxLat = Number(values[argIdx++]);
        const minLng = Number(values[argIdx++]);
        const maxLng = Number(values[argIdx++]);
        filtered = filtered.filter(
          (p) => p.lat >= minLat && p.lat <= maxLat && p.lng >= minLng && p.lng <= maxLng
        );
      }

      let prefixPattern = "";
      if (upper.includes("NAME LIKE ?")) {
        const pattern = unescapeLikePattern(String(values[argIdx]));
        prefixPattern = pattern;
        const likeCount = upper.includes("BRANCH LIKE ?") ? 5 : 4;
        argIdx += likeCount;
        filtered = filtered.filter(
          (p) =>
            p.name.toLowerCase().includes(pattern) ||
            (p.branch ?? "").toLowerCase().includes(pattern) ||
            p.city.toLowerCase().includes(pattern) ||
            p.district.toLowerCase().includes(pattern) ||
            p.address.toLowerCase().includes(pattern)
        );
      }

      if (upper.includes("CATEGORY = ?")) {
        const cat = String(values[argIdx++]);
        filtered = filtered.filter((p) => p.category === cat);
      }

      if (upper.includes("CITY = ?")) {
        const city = String(values[argIdx++]);
        filtered = filtered.filter((p) => p.city === city);
      }

      const hasPrefixRank = upper.includes("CASE WHEN NAME LIKE ?");
      let refLat: number | null = null;
      let refLng: number | null = null;
      let cosScale = 1;
      if (hasPrefixRank) {
        argIdx += 1;
      }
      if (upper.includes("(LAT - ?) * (LAT - ?)")) {
        refLat = Number(values[argIdx++]);
        argIdx++;
        refLng = Number(values[argIdx++]);
        argIdx++;
        if (upper.includes("* ?) ASC")) {
          cosScale = Number(values[argIdx++]);
        }
      }

      if (hasPrefixRank || refLat !== null) {
        filtered.sort((a, b) => {
          if (hasPrefixRank && prefixPattern) {
            const pa = a.name.toLowerCase().startsWith(prefixPattern) ? 0 : 1;
            const pb = b.name.toLowerCase().startsWith(prefixPattern) ? 0 : 1;
            if (pa !== pb) return pa - pb;
          }
          if (refLat !== null && refLng !== null) {
            const da = (a.lat - refLat) ** 2 + (a.lng - refLng) ** 2 * cosScale;
            const db = (b.lat - refLat) ** 2 + (b.lng - refLng) ** 2 * cosScale;
            return da - db;
          }
          return 0;
        });
      }

      const limitMatch = /LIMIT\s+\?/i.exec(sql);
      if (limitMatch) {
        const lim = Number(values[argIdx] ?? 100);
        filtered = filtered.slice(0, lim);
      }

      return { values: filtered.map((p) => ({ ...p })) };
    }

    return { values: [] };
  }
}
