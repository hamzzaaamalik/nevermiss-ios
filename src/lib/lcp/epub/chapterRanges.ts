// COPY of admin/src/lib/chapterRanges.ts (Build 53), for the iPad's LCP books. Keep in step.
// Keeps a book's `chapters` in step with its `pages` while an admin edits
// (Build 38). Chapters hold their own copies of their pages; the iPad app
// counts those to find chapter boundaries, so inserting or deleting a page
// without updating chapters moved every later boundary.
import type { BookPage } from "./types";

export interface ChapterRange { start: number; end: number }
type Chapter = { pages?: unknown[] } & Record<string, unknown>;

const key = (p: unknown): string => {
  const q = (p ?? {}) as Record<string, unknown>;
  const s = (v: unknown) => (typeof v === "string" ? v : "");
  return `${s(q.leftBody)}|${s(q.rightBody)}|${s(q.leftChapter)}`;
};

/** Page ranges [start, end) in `pages` covered by each chapter, or null
 *  when the book has no chapters (or they can't be lined up). */
export function chapterRanges(pages: BookPage[], chapters: unknown): ChapterRange[] | null {
  if (!Array.isArray(chapters) || chapters.length === 0) return null;
  const chs = chapters as Chapter[];
  const firstPage = chs.find(c => Array.isArray(c.pages) && c.pages.length > 0)?.pages?.[0];
  if (!firstPage) return null;
  // Pages before the first chapter (an imported title page): find where
  // chapter one really starts.
  let offset = 0;
  const want = key(firstPage);
  for (let i = 0; i < Math.min(pages.length, 6); i++) {
    if (key(pages[i]) === want) { offset = i; break; }
  }
  const out: ChapterRange[] = [];
  let n = offset;
  for (const c of chs) {
    const len = Array.isArray(c.pages) ? c.pages.length : 0;
    out.push({ start: n, end: n + len });
    n += len;
  }
  return n <= pages.length ? out : null;
}

/** Ranges after inserting a page right after index `after`. */
export function rangesAfterInsert(ranges: ChapterRange[], after: number): ChapterRange[] {
  return ranges.map(r => r.start > after ? { start: r.start + 1, end: r.end + 1 } : r.end > after ? { start: r.start, end: r.end + 1 } : r);
}

/** Ranges after deleting page `i` (empty chapters are kept as empty). */
export function rangesAfterDelete(ranges: ChapterRange[], i: number): ChapterRange[] {
  return ranges.map(r => r.start > i ? { start: r.start - 1, end: r.end - 1 } : r.end > i ? { start: r.start, end: r.end - 1 } : r);
}

/** Chapters rebuilt from the current pages. Picture data stays only in
 *  `pages` (the app reads pictures from there), so chapters stay small. */
export function rebuildChapters(pages: BookPage[], chapters: unknown, ranges: ChapterRange[]): unknown {
  if (!Array.isArray(chapters)) return chapters;
  return (chapters as Chapter[])
    .map((c, i) => {
      const r = ranges[i];
      if (!r) return c;
      return {
        ...c,
        pages: pages.slice(r.start, r.end).map(p => {
          const { imageUrl: _img, images: _imgs, ...rest } = p as BookPage & { images?: unknown };
          void _img; void _imgs;
          return rest;
        }),
      };
    })
    .filter(c => Array.isArray(c.pages) && c.pages.length > 0);
}
