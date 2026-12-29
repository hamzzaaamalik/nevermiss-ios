// Build 53: Apple's own rating prompt (Rick's review instructions v1.1,
// "after launch"): on the grown-up's iPad, after a completed visit, at an
// appropriate interval. Never a reward, never forced, never only for people
// who seemed happy. Apple shows it at most three times a year and never in
// TestFlight builds, so asking is always safe.
import { Capacitor, registerPlugin } from "@capacitor/core";

const AppReview = registerPlugin<{ requestReview(): Promise<{ asked: boolean }> }>("NeverMissAppReview");

const KEY = "nm_app_rating_v1";
/** A few visits first, so the family knows the app. */
const MIN_VISITS = 3;
/** Then at most every four months. */
const INTERVAL_MS = 120 * 24 * 60 * 60 * 1000;

interface State { visits: number; lastAsk: number | null }
function read(): State {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<State>;
    return { visits: Number(s.visits) || 0, lastAsk: typeof s.lastAsk === "number" ? s.lastAsk : null };
  } catch { return { visits: 0, lastAsk: null }; }
}
function write(s: State) { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* not kept */ } }

/** One more completed visit on this iPad. */
export function noteCompletedVisit(): void {
  const s = read();
  write({ ...s, visits: s.visits + 1 });
}

/** Whether Apple's prompt may be shown now (also true on the web, for tests: nothing is shown there). */
export function appRatingDue(now = Date.now()): boolean {
  const s = read();
  return s.visits >= MIN_VISITS && (s.lastAsk == null || now - s.lastAsk >= INTERVAL_MS);
}

/** Asks Apple to show its rating prompt, when it's due. Returns whether it asked. */
export async function maybeAskForAppRating(): Promise<boolean> {
  if (!appRatingDue()) return false;
  write({ ...read(), lastAsk: Date.now() });
  if (!(Capacitor.isNativePlatform() && Capacitor.getPlatform() === "ios")) return false;
  try { return (await AppReview.requestReview()).asked; } catch { return false; }
}
