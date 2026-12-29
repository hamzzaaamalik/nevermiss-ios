// COPY of admin/src/lib/bookEnding.ts (Build 53), for the iPad's LCP books. Keep in step.
// The end of a book in NeverMiss order (Rick's Build 41 review): the story,
// then the NeverMiss goodbye page with its heart QR, then the publisher's
// pages (About This Book, notes, licence). The publisher's pages stay in
// the book after the goodbye but leave the chapter list: the iPad finds
// chapters by counting their pages from the first one, so a page in front
// of a chapter would shift it.
import type { BookPage } from "./types";
import { chapterRanges } from "./chapterRanges";

type Chapter = { title?: unknown; isBackMatter?: unknown; pages?: unknown[] } & Record<string, unknown>;

/** The NeverMiss goodbye page, as the server adds it to an imported book.
 *  The iPad draws the design itself; this text is what older apps show. */
export const GOODBYE_PAGE: BookPage = {
  signOff: true,
  rightIsTitle: true,
  rightTitle: "NeverMiss.",
  rightTitleSub: "Never miss a story. Never miss a memory.",
  rightBody:
    "We hope you enjoyed your NeverMiss story.\n\n" +
    "The story may be over.\n" +
    "The time together is what matters.\n\n" +
    "Reading Builds Literacy.\n" +
    "Reading Together Builds Love.\n\n" +
    "Find more ways to read together and grow closer.\n" +
    "NeverMiss.Family",
} as BookPage;

const BACK_LABEL = /^About this book/i;
const isBackPage = (p: BookPage | undefined) => !!p && (!!p.isBackMatter || BACK_LABEL.test(String(p.leftChapter ?? "")));
const isBackChapter = (c: Chapter) => !!c.isBackMatter || BACK_LABEL.test(String(c.title ?? ""));
/** The plain-text goodbye some early imports carry after the real one. */
const isOldGoodbyeText = (p: BookPage | undefined) =>
  !!p && !p.signOff && !p.leftChapter && /^We hope you enjoyed/i.test(String(p.rightBody ?? "").trim());

export type EndingPlan = {
  pages: BookPage[];
  chapters: unknown;
  /** For each new page, the index it had before (-1 for a new page), so
   *  the server can move saved places and words with their pages. */
  order: number[];
  notes: string[];
};

/** The book's pages and chapters with the ending in NeverMiss order, or
 *  null when it already is. `addGoodbye`: add the goodbye page when the
 *  book has none (imported books; hand-made books don't get one). */
export function arrangeEnding(pages: BookPage[], chapters: unknown, { addGoodbye }: { addGoodbye: boolean }): EndingPlan | null {
  if (pages.length === 0) return null;
  const chs = Array.isArray(chapters) ? (chapters as Chapter[]) : null;
  const ranges = chs ? chapterRanges(pages, chs) : null;

  // Pages of the publisher's sections: by chapter when the chapters line
  // up with the pages, and by each page's own label either way.
  const back = new Set<number>();
  if (chs && ranges) chs.forEach((c, i) => { if (isBackChapter(c)) for (let j = ranges[i].start; j < ranges[i].end; j++) back.add(j); });
  pages.forEach((p, i) => { if (isBackPage(p)) back.add(i); });
  const isTail = (i: number) => back.has(i) || !!pages[i].signOff || isOldGoodbyeText(pages[i]);

  // The story ends at its last page that isn't one of those.
  let last = pages.length - 1;
  while (last > 0 && isTail(last)) last--;
  const story = pages.slice(0, last + 1).map((_, i) => i);
  const tail = pages.map((_, i) => i).slice(last + 1);
  const goodbyes = tail.filter(i => pages[i].signOff);
  const backTail = tail.filter(i => back.has(i) && !pages[i].signOff);
  const dropped = tail.filter(i => !goodbyes.includes(i) && !backTail.includes(i));

  const notes: string[] = [];
  const order: number[] = [...story];
  if (goodbyes.length > 0) order.push(goodbyes[0]);
  else if (addGoodbye) { order.push(-1); notes.push("Added the NeverMiss goodbye page."); }
  order.push(...backTail);
  if (goodbyes.length > 1) notes.push("Removed a second goodbye page.");
  if (dropped.length > 0) notes.push(`Removed ${dropped.length} old plain-text goodbye page${dropped.length === 1 ? "" : "s"}.`);

  // Chapters: the publisher's sections after the story leave the list.
  const backChapterIdx = chs && ranges ? chs.map((c, i) => (isBackChapter(c) && ranges[i].start > last ? i : -1)).filter(i => i >= 0) : [];
  const newChapters = chs && backChapterIdx.length > 0 ? chs.filter((_, i) => !backChapterIdx.includes(i)) : chapters;

  const sameOrder = order.length === pages.length && order.every((o, i) => o === i);
  if (sameOrder && backChapterIdx.length === 0) return null;
  if (!sameOrder && goodbyes.length > 0 && backTail.some(i => i < goodbyes[0])) notes.push("Moved the NeverMiss goodbye before About This Book.");
  if (backChapterIdx.length > 0) notes.push("About This Book is after the goodbye, outside the chapter list.");
  return { pages: order.map(o => (o === -1 ? { ...GOODBYE_PAGE } : pages[o])), chapters: newChapters, order, notes };
}
