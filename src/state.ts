import type {
  BookmarkRecord,
  DbDatabase,
  PlaceCategory,
  ThemeMode,
  TownshipRecord,
} from "./types.js";
import { listBookmarks } from "./native/db.js";

export type AppTab = "explore" | "search" | "saved" | "settings";

export interface AppRuntimeState {
  db: DbDatabase;
  townships: TownshipRecord[];
  activeTab: AppTab;
  currentRadiusM: number;
  currentLat: number | null;
  currentLng: number | null;
  lastTtsScript: string;
  isSpeaking: boolean;
  isLocating: boolean;
  searchCategory: PlaceCategory | "all";
  themeMode: ThemeMode;
  bookmarks: BookmarkRecord[];
  savedKeySet: Set<string>;
}

export function createAppState(
  db: DbDatabase,
  townships: TownshipRecord[]
): AppRuntimeState {
  return {
    db,
    townships,
    activeTab: "explore",
    currentRadiusM: 500,
    currentLat: null,
    currentLng: null,
    lastTtsScript: "",
    isSpeaking: false,
    isLocating: false,
    searchCategory: "all",
    themeMode: "auto",
    bookmarks: [],
    savedKeySet: new Set<string>(),
  };
}

export async function refreshBookmarksInState(
  state: AppRuntimeState
): Promise<BookmarkRecord[]> {
  const bookmarks = await listBookmarks(state.db);
  state.bookmarks = bookmarks;
  state.savedKeySet = new Set(bookmarks.map((b) => b.place_key));
  return bookmarks;
}
