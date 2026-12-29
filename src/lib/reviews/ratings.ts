// Build 53: each book's average stars and number of published ratings, from
// /api/books/index. Kept on this iPad so the Library shows them at once on
// the next launch; a review written here updates its book straight away.
import { useSyncExternalStore } from "react";
import type { BookRating } from "../api";

const KEY = "nm_ratings_v1";
let ratings = new Map<string, BookRating>(((): Array<[string, BookRating]> => {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, unknown>;
    return Object.entries(raw).filter((e): e is [string, BookRating] => isRating(e[1]));
  } catch { return []; }
})());
const listeners = new Set<() => void>();

function isRating(v: unknown): v is BookRating {
  return !!v && typeof v === "object" && typeof (v as BookRating).avg === "number" && typeof (v as BookRating).count === "number";
}
function changed() {
  try { localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(ratings))); } catch { /* not kept */ }
  for (const l of listeners) l();
}

/** From the book index: every book's rating (a book without one is "Not yet rated"). */
export function rememberRatings(index: Array<{ id: string; rating?: unknown }>): void {
  // An older server sends no ratings at all: keep what this iPad knows.
  if (!index.some(e => "rating" in e)) return;
  const next = new Map<string, BookRating>();
  for (const e of index) if (isRating(e.rating)) next.set(e.id, { avg: e.rating.avg, count: e.rating.count });
  ratings = next;
  changed();
}

/** After a review here: this book's new summary. */
export function setBookRating(bookId: string, avg: number | null, count: number): void {
  const next = new Map(ratings);
  if (avg != null && count > 0) next.set(bookId, { avg, count }); else next.delete(bookId);
  ratings = next;
  changed();
}

function subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; }
const snapshot = () => ratings;

/** The rating of one book (re-renders when ratings change). */
export function useBookRating(bookId: string | null | undefined): BookRating | null {
  const map = useSyncExternalStore(subscribe, snapshot, snapshot);
  return bookId ? map.get(bookId) ?? null : null;
}
