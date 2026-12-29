// Protected (LCP) books on this iPad, Build 53 test version. Hidden from
// families: they show only while the test switch is on (Menu > Help &
// Feedback, tap the build number 7 times).
//
// Rules (EDRLab, from Rick's LCP call):
// - Each iPad unlocks its own copy; the iPads share only positions.
// - The decrypted text stays in this iPad's memory: it's never saved (not in
//   the book cache, not in localStorage) and never sent to our server or AI.
import { useSyncExternalStore } from "react";
import { NeverMissLCP, lcpLibrary, type LcpBookInfo, type LcpFailReason, type LcpOpenResult } from "./plugin";
import type { ZipEntry, ZipLike } from "./epub/types";

export const PROTECTED_PREFIX = "lcp-";
export const isProtectedId = (bookId: string | null | undefined): boolean => !!bookId && bookId.startsWith(PROTECTED_PREFIX);
export const protectedBookId = (lcpId: string) => `${PROTECTED_PREFIX}${lcpId}`;
const lcpIdOf = (bookId: string) => bookId.slice(PROTECTED_PREFIX.length);

// ── The test switch ──
const SWITCH = "nm_lcp_test_v1";
export function lcpTestOn(): boolean {
  try { return localStorage.getItem(SWITCH) === "1"; } catch { return false; }
}
export function setLcpTestOn(on: boolean): void {
  try { if (on) localStorage.setItem(SWITCH, "1"); else localStorage.removeItem(SWITCH); } catch { /* not kept */ }
  emit();
}

/** Help & Feedback asks the app to show the Protected books sheet. */
const OPEN_EVENT = "nm:lcp-open-sheet";
export function openProtectedBooksSheet(): void {
  window.dispatchEvent(new Event(OPEN_EVENT));
}
export function onOpenProtectedBooksSheet(cb: () => void): () => void {
  window.addEventListener(OPEN_EVENT, cb);
  return () => window.removeEventListener(OPEN_EVENT, cb);
}

// ── State shared with React ──
export interface ProtectedState {
  on: boolean;
  library: "test" | "standin" | null;
  books: LcpBookInfo[];
  /** Book ids unlocked and turned into pages this launch. */
  ready: Record<string, true>;
}
let state: ProtectedState = { on: lcpTestOn(), library: null, books: [], ready: {} };
const listeners = new Set<() => void>();
function emit(patch: Partial<ProtectedState> = {}) {
  state = { ...state, ...patch, on: lcpTestOn() };
  for (const l of listeners) l();
}
export function useProtectedBooks(): ProtectedState {
  return useSyncExternalStore(
    cb => { listeners.add(cb); return () => listeners.delete(cb); },
    () => state,
  );
}
export function protectedState(): ProtectedState { return state; }

/** Reads the books kept on this iPad (and which LCP library the build has). */
export async function refreshProtectedBooks(): Promise<LcpBookInfo[]> {
  const library = await lcpLibrary();
  if (!library) { emit({ library: null, books: [] }); return []; }
  try {
    const { books } = await NeverMissLCP.list();
    emit({ library, books });
    return books;
  } catch {
    emit({ library, books: [] });
    return [];
  }
}

export type UnlockResult =
  | { ok: true; raw: Record<string, unknown> }
  | { ok: false; reason: LcpFailReason | "converting"; hint?: string; wrong?: boolean; date?: string; notYet?: boolean; message?: string };

/** Book pages made this launch, by NeverMiss book id. Memory only. */
const converted = new Map<string, Record<string, unknown>>();
const inFlight = new Map<string, Promise<UnlockResult>>();

/**
 * Unlocks a book (with the passphrase when it isn't known on this iPad yet)
 * and turns it into NeverMiss pages, here on the iPad.
 */
export function unlockProtectedBook(bookId: string, passphrase?: string): Promise<UnlockResult> {
  const done = converted.get(bookId);
  if (done) return Promise.resolve({ ok: true, raw: done });
  const running = inFlight.get(bookId);
  if (running && !passphrase) return running;
  const job = (async (): Promise<UnlockResult> => {
    let opened: LcpOpenResult;
    try { opened = await NeverMissLCP.openBook({ id: lcpIdOf(bookId), ...(passphrase ? { passphrase } : {}) }); }
    catch (e) { return { ok: false, reason: "other", message: e instanceof Error ? e.message : String(e) }; }
    if (!opened.ok) return opened;
    try {
      const zip = await lcpZip(lcpIdOf(bookId), opened.entries);
      // The importer loads only when a protected book is unlocked.
      const { parseEpub, parsedEpubToCreateBody } = await import("./epub/epub");
      const parsed = await parseEpub({ name: opened.title || "Protected book", zip });
      const body = parsedEpubToCreateBody(parsed) as Record<string, unknown>;
      const raw: Record<string, unknown> = {
        ...body,
        id: bookId,
        title: opened.title || String(body.title ?? "Protected book"),
        author: opened.author || String(body.author ?? ""),
        tagline: "A protected test book (LCP)",
        published: true,
        protected: true,
      };
      converted.set(bookId, raw);
      emit({ ready: { ...state.ready, [bookId]: true } });
      return { ok: true, raw };
    } catch (e) {
      return { ok: false, reason: "converting", message: e instanceof Error ? e.message : String(e) };
    }
  })();
  inFlight.set(bookId, job);
  void job.finally(() => { if (inFlight.get(bookId) === job) inFlight.delete(bookId); });
  return job;
}

/** The pages of a book unlocked this launch (memory only), if any. */
export function protectedRaw(bookId: string): Record<string, unknown> | undefined {
  return converted.get(bookId);
}

/** Forget every unlocked book (sign out, switch off, or a removed book). */
export function lockProtectedBooks(bookId?: string): void {
  if (bookId) converted.delete(bookId); else converted.clear();
  const ready = { ...state.ready };
  if (bookId) delete ready[bookId]; else for (const k of Object.keys(ready)) delete ready[k];
  emit({ ready });
  void NeverMissLCP.closeBook(bookId ? { id: lcpIdOf(bookId) } : {}).catch(() => {});
}

export async function removeProtectedBook(bookId: string): Promise<void> {
  lockProtectedBooks(bookId);
  await NeverMissLCP.removeBook({ id: lcpIdOf(bookId) }).catch(() => {});
  await refreshProtectedBooks();
}

/** What a grown-up sees when a book can't be opened. */
export function unlockProblem(r: { reason: string; date?: string; notYet?: boolean; message?: string }): string {
  const when = r.date ? new Date(r.date).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "";
  switch (r.reason) {
    case "revoked": return `This book's licence was cancelled by the shop${when ? ` on ${when}` : ""}, so it can't be opened any more.`;
    case "expired": return r.notYet ? `This loan starts on ${when}.` : `This loan ended${when ? ` on ${when}` : ""}.`;
    case "returned": return `This book was returned${when ? ` on ${when}` : ""}.`;
    case "cancelled": return `This licence was cancelled${when ? ` on ${when}` : ""}.`;
    case "network": return "Couldn't reach the book's licence server. Check the internet and try again.";
    case "not_license": return "That file isn't an LCP licence (.lcpl).";
    case "not_epub": return "That licence is for a PDF or audiobook. NeverMiss reads EPUB books only.";
    case "integrity": return "This licence didn't pass its checks. With the test library, only EDRLab's test books open.";
    case "missing": return "This book isn't on this iPad any more. Add its licence file again.";
    case "damaged": return "The book file couldn't be read. Remove it and add the licence again.";
    case "storage": return "There isn't room on this iPad for the book.";
    case "converting": return "The book opened but couldn't be turned into pages.";
    case "passphrase": return "This book needs its passphrase.";
    default: return r.message ? `That didn't work (${r.message}).` : "That didn't work. Please try again.";
  }
}

/**
 * The unlocked book's files as the importer's zip. The plugin lists the
 * book's files (its manifest); container.xml and the OPF are added here.
 */
async function lcpZip(lcpId: string, entries: string[]): Promise<ZipLike> {
  const byKey = new Map<string, string>();
  const names: string[] = [];
  const add = (p: string) => {
    const native = p.replace(/^\/+/, "");
    if (!native || byKey.has(native)) return;
    names.push(native);
    byKey.set(native, native);
    let decoded = native;
    try { decoded = decodeURIComponent(native); } catch { /* keep */ }
    if (!byKey.has(decoded)) byKey.set(decoded, native);
  };
  const text = new Map<string, Promise<string>>();
  const readText = (p: string) => {
    let t = text.get(p);
    if (!t) {
      t = NeverMissLCP.readFile({ id: lcpId, path: p, as: "text" }).then(r => {
        if (!r.found) throw new Error(`${p} isn't in the book`);
        return r.text ?? "";
      });
      text.set(p, t);
    }
    return t;
  };
  add("META-INF/container.xml");
  for (const e of entries) add(e);
  const container = await readText("META-INF/container.xml").catch(() => "");
  const opf = /full-path\s*=\s*["']([^"']+)["']/i.exec(container)?.[1];
  if (opf) add(opf);

  const entry = (native: string): ZipEntry => ({
    name: native,
    dir: false,
    async: ((type: "string" | "uint8array") => (type === "string"
      ? readText(native)
      : NeverMissLCP.readFile({ id: lcpId, path: native, as: "base64" }).then(r => {
          if (!r.found || !r.base64) throw new Error(`${native} isn't in the book`);
          const bin = atob(r.base64);
          const out = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
          return out;
        }))) as ZipEntry["async"],
  });
  return {
    forEach(cb) { for (const n of names) cb(n, entry(n)); },
    file(path) {
      const native = byKey.get(path.replace(/^\/+/, ""));
      return native ? entry(native) : null;
    },
  };
}

/** Watches the native download of a newly added book. */
export function onAddProgress(cb: (percent: number) => void): () => void {
  let handle: { remove: () => Promise<void> } | null = null;
  let gone = false;
  void NeverMissLCP.addListener("lcpProgress", e => cb(e.percent)).then(h => { if (gone) void h.remove(); else handle = h; }).catch(() => {});
  return () => { gone = true; void handle?.remove(); };
}
