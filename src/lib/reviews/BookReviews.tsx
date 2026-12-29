// Build 53: book reviews on Nana's iPad (Rick's "Review implementation
// instructions" v1.1, Dec 18). A grown-up who read the book together may
// rate it: stars are required; an age, how they read it, quick tags and a
// short comment are optional. Families see the average, the common tags and
// comments NeverMiss has checked, each from a "Verified reader" (no names,
// photos or anything about the child). Optional and never in the way of
// reading: from the book in the Library, or a "Not now" invitation on the
// end-of-visit card.
import { useEffect, useMemo, useState } from "react";
import { api, ApiError, type BookReviewsData, type MyReview, type PublicReview, type ReadingMode, type ReportReason, type ReviewOptions } from "../api";
import { setBookRating, useBookRating } from "./ratings";

const FONT = "DM Sans, sans-serif";
const SERIF = "Playfair Display, serif";
const INK = "var(--lk-ink, #F7F0E3)";
const MUTED = "var(--lk-ink-650, rgba(247,240,227,0.65))";
const FAINT = "var(--lk-ink-500, rgba(247,240,227,0.5))";
const ACCENT = "var(--lk-accent, #C9922A)";
const ACCENT_T = "var(--lk-accent-t, #f7c95d)";
const NAVY = "var(--lk-navy, #1B2B4B)";
const STAR_ON = "#f7c95d";
const STAR_OFF = "var(--lk-track, rgba(255,255,255,0.18))";

/** Used if the server's list can't be read (the same words as the server's). */
const FALLBACK_OPTIONS: ReviewOptions = {
  ages: ["4-5", "5-7", "7-10", "10-13"],
  modes: [{ id: "read_to", label: "Read to child" }, { id: "shared", label: "Shared reading" }, { id: "self", label: "I can read" }],
  tags: ["Made us laugh", "Great bedtime read", "Good for new readers", "Loved the illustrations", "Inspired great conversations", "Couldn't wait to read more", "More challenging than expected", "Not quite right for us"],
  commentMax: 500,
};
let optionsCache: ReviewOptions | null = null;
async function loadOptions(): Promise<ReviewOptions> {
  if (optionsCache) return optionsCache;
  try { optionsCache = await api.reviews.options(); } catch { return FALLBACK_OPTIONS; }
  return optionsCache;
}
const modeLabel = (m: ReadingMode | null, o: ReviewOptions) => (m ? o.modes.find(x => x.id === m)?.label ?? null : null);

/** Stars, partly filled for averages (4.3 fills a third of the fifth). */
export function Stars({ value, size = 18, label }: { value: number; size?: number; label?: string }) {
  return (
    <span role="img" aria-label={label ?? `${value} out of 5 stars`} style={{ display: "inline-flex", gap: Math.round(size * 0.08), lineHeight: 1 }}>
      {[0, 1, 2, 3, 4].map(i => {
        const fill = Math.max(0, Math.min(1, value - i));
        return (
          <span key={i} aria-hidden style={{ position: "relative", width: size, height: size, fontSize: size, display: "inline-block" }}>
            <span style={{ position: "absolute", inset: 0, color: STAR_OFF }}>★</span>
            <span style={{ position: "absolute", inset: 0, color: STAR_ON, width: `${fill * 100}%`, overflow: "hidden", whiteSpace: "nowrap" }}>★</span>
          </span>
        );
      })}
    </span>
  );
}

/** "★★★★☆ 4.2 · 12 ratings", or "Not yet rated", for a book card. */
export function RatingLine({ bookId, size = 14, testId, hideEmpty = false }: { bookId: string; size?: number; testId?: string; hideEmpty?: boolean }) {
  const r = useBookRating(bookId);
  if (!r && hideEmpty) return null;
  return (
    <span data-testid={testId} style={{ display: "inline-flex", alignItems: "center", gap: 6, fontFamily: FONT, fontSize: size, color: MUTED, fontWeight: 700 }}>
      {r ? (
        <>
          <Stars value={r.avg} size={size + 2} label={`${r.avg.toFixed(1)} out of 5 stars, ${r.count} rating${r.count === 1 ? "" : "s"}`} />
          <span style={{ color: INK }}>{r.avg.toFixed(1)}</span>
          <span>· {r.count} rating{r.count === 1 ? "" : "s"}</span>
        </>
      ) : <span>Not yet rated</span>}
    </span>
  );
}

export function BigButton({ children, onClick, ghost, danger, disabled, testId }: { children: React.ReactNode; onClick: () => void; ghost?: boolean; danger?: boolean; disabled?: boolean; testId?: string }) {
  return (
    <button type="button" data-testid={testId} onClick={onClick} disabled={disabled} style={{
      minHeight: 58, padding: "0 26px", borderRadius: 999, cursor: disabled ? "default" : "pointer", touchAction: "manipulation",
      background: danger ? "rgba(239,68,68,0.14)" : ghost ? "var(--lk-fill-060, rgba(255,255,255,0.06))" : "linear-gradient(135deg, var(--lk-accent-hi, #f7c95d) 0%, var(--lk-accent, #C9922A) 60%, var(--lk-accent-2, #d97706) 100%)",
      border: danger ? "1.5px solid rgba(239,68,68,0.55)" : ghost ? "1.5px solid var(--lk-line-250, rgba(255,255,255,0.25))" : "none",
      color: danger ? "#fca5a5" : ghost ? INK : NAVY, fontFamily: FONT, fontSize: 19, fontWeight: 800, opacity: disabled ? 0.55 : 1,
      boxShadow: ghost || danger ? "none" : "0 8px 22px var(--lk-accent-450, rgba(201,146,42,0.45))",
    }}>{children}</button>
  );
}

function Chip({ on, children, onClick, testId }: { on: boolean; children: React.ReactNode; onClick: () => void; testId?: string }) {
  return (
    <button type="button" aria-pressed={on} data-testid={testId} onClick={onClick} style={{
      minHeight: 48, padding: "0 18px", borderRadius: 999, cursor: "pointer", touchAction: "manipulation",
      background: on ? "var(--lk-accent-220, rgba(201,146,42,0.22))" : "var(--lk-fill-060, rgba(255,255,255,0.06))",
      border: `1.5px solid ${on ? ACCENT : "var(--lk-line-200, rgba(255,255,255,0.2))"}`,
      color: on ? ACCENT_T : INK, fontFamily: FONT, fontSize: 16, fontWeight: 700,
    }}>{on ? "✓ " : ""}{children}</button>
  );
}

export function Sheet({ children, onClose, testId, label }: { children: React.ReactNode; onClose: () => void; testId?: string; label: string }) {
  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, zIndex: 9200, background: "var(--lk-deep-720, rgba(8,15,30,0.72))", display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
      <div data-testid={testId} role="dialog" aria-modal="true" aria-label={label} onClick={e => e.stopPropagation()} className="nm-kb-pad" style={{
        position: "relative", width: "min(760px, 100%)", maxHeight: "92%", overflowY: "auto", WebkitOverflowScrolling: "touch",
        background: "var(--lk-n-0f1d36, #0f1d36)", border: "1px solid var(--lk-accent-450, rgba(201,146,42,0.45))",
        borderRadius: 26, padding: "28px 28px 26px", textAlign: "left", boxShadow: "0 24px 60px var(--lk-shadow-700, rgba(0,0,0,0.7))", animation: "fade-in 0.18s ease-out",
      }}>
        <button type="button" aria-label="Close" onClick={onClose} style={{
          position: "absolute", top: 14, right: 14, width: 48, height: 48, borderRadius: "50%", cursor: "pointer",
          background: "var(--lk-fill-080, rgba(255,255,255,0.08))", border: "1px solid var(--lk-line-200, rgba(255,255,255,0.2))", color: INK, fontSize: 18, fontWeight: 700,
        }}>✕</button>
        {children}
      </div>
    </div>
  );
}

const sectionLabel: React.CSSProperties = { color: ACCENT_T, fontFamily: FONT, fontSize: 13, fontWeight: 800, letterSpacing: "0.1em", textTransform: "uppercase", margin: "22px 0 10px" };
const when = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", year: "numeric" });

/**
 * A book's reviews: the average, the star spread, common tags and checked
 * comments, with "Review this book" (or "Change my review") for a grown-up
 * who read it. `startWriting` opens the form straight away (the end-of-visit
 * invitation).
 */
export function BookReviewsSheet({ bookId, title, onClose, startWriting = false }: {
  bookId: string; title: string; onClose: () => void; startWriting?: boolean;
}) {
  const [data, setData] = useState<BookReviewsData | null>(null);
  const [failed, setFailed] = useState(false);
  const [writing, setWriting] = useState(startWriting);
  const [options, setOptions] = useState<ReviewOptions>(optionsCache ?? FALLBACK_OPTIONS);
  const [note, setNote] = useState<string | null>(null);
  const load = () => api.reviews.forBook(bookId).then(d => {
    setData(d); setFailed(false);
    setBookRating(bookId, d.summary.avg, d.summary.count);
    return d;
  }).catch(() => { setFailed(true); return null; });
  useEffect(() => { void load(); void loadOptions().then(setOptions); }, [bookId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (writing) {
    return (
      <Sheet onClose={onClose} testId="review-form" label={`Review ${title}`}>
        <ReviewForm
          bookId={bookId} title={title} options={options} initial={data?.mine ?? null}
          // The fresh stars and count load before the thanks shows, so they always match.
          onDone={async (msg) => { await load(); setNote(msg); setWriting(false); }}
          onSkip={() => (startWriting && !data?.mine ? onClose() : setWriting(false))}
        />
      </Sheet>
    );
  }
  const s = data?.summary;
  const mine = data?.mine ?? null;
  return (
    <Sheet onClose={onClose} testId="book-reviews" label={`Reviews of ${title}`}>
      <div style={{ fontFamily: SERIF, fontSize: 28, fontWeight: 700, color: INK, paddingRight: 56, lineHeight: 1.2 }}>{title}</div>
      {!data && !failed && <div style={{ color: MUTED, fontFamily: FONT, fontSize: 17, marginTop: 18 }}>Loading reviews…</div>}
      {failed && <div style={{ color: MUTED, fontFamily: FONT, fontSize: 17, marginTop: 18 }}>Reviews couldn't load. Please check the internet and try again.</div>}
      {data && s && (
        <>
          <div data-testid="reviews-summary" style={{ display: "flex", gap: 24, alignItems: "center", flexWrap: "wrap", marginTop: 14 }}>
            {s.count > 0 && s.avg != null ? (
              <div>
                <div style={{ display: "flex", alignItems: "baseline", gap: 10 }}>
                  <span style={{ fontFamily: SERIF, fontSize: 44, fontWeight: 700, color: INK, lineHeight: 1 }}>{s.avg.toFixed(1)}</span>
                  <Stars value={s.avg} size={28} />
                </div>
                <div style={{ color: MUTED, fontFamily: FONT, fontSize: 16, fontWeight: 700, marginTop: 6 }}>{s.count} rating{s.count === 1 ? "" : "s"} from verified readers</div>
              </div>
            ) : (
              <div style={{ color: INK, fontFamily: FONT, fontSize: 20, fontWeight: 800 }}>Not yet rated</div>
            )}
            {s.count > 0 && (
              <div aria-hidden style={{ flex: "1 1 220px", display: "grid", gap: 4 }}>
                {s.stars.map(x => (
                  <div key={x.stars} style={{ display: "flex", alignItems: "center", gap: 8, fontFamily: FONT, fontSize: 13, color: MUTED, fontWeight: 700 }}>
                    <span style={{ width: 22, textAlign: "right" }}>{x.stars}★</span>
                    <span style={{ flex: 1, height: 8, borderRadius: 99, background: STAR_OFF, overflow: "hidden" }}>
                      <span style={{ display: "block", height: "100%", width: `${(x.count / s.count) * 100}%`, background: STAR_ON }} />
                    </span>
                    <span style={{ width: 24 }}>{x.count}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
          {s.tags.length > 0 && (
            <>
              <div style={sectionLabel}>Families say</div>
              <div data-testid="reviews-tags" style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                {s.tags.map(t => (
                  <span key={t.tag} style={{ padding: "8px 14px", borderRadius: 999, background: "var(--lk-fill-060, rgba(255,255,255,0.06))", border: "1px solid var(--lk-line-200, rgba(255,255,255,0.2))", color: INK, fontFamily: FONT, fontSize: 15, fontWeight: 700 }}>
                    {t.tag} <span style={{ color: MUTED }}>· {t.count}</span>
                  </span>
                ))}
              </div>
            </>
          )}

          {note && <div data-testid="review-note" style={{ marginTop: 18, padding: "12px 16px", borderRadius: 14, background: "rgba(34,197,94,0.12)", border: "1px solid rgba(34,197,94,0.4)", color: INK, fontFamily: FONT, fontSize: 16, fontWeight: 700 }}>{note}</div>}

          <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center", marginTop: 20 }}>
            {data.canReview && <BigButton testId="review-write" onClick={() => { setNote(null); setWriting(true); }}>{mine ? "Change my review" : "★ Review this book"}</BigButton>}
            {!data.canReview && data.reason === "read_first" && (
              <div data-testid="review-read-first" style={{ color: MUTED, fontFamily: FONT, fontSize: 16, fontWeight: 600, lineHeight: 1.5 }}>You can review this book after you've read it together.</div>
            )}
          </div>
          {mine && !note && <MyReviewState mine={mine} />}

          <div style={sectionLabel}>Comments</div>
          {data.reviews.filter(r => r.comment || r.mine).length === 0 ? (
            <div style={{ color: MUTED, fontFamily: FONT, fontSize: 16 }}>No comments yet.</div>
          ) : (
            <div data-testid="reviews-list" style={{ display: "grid", gap: 12 }}>
              {data.reviews.filter(r => r.comment || r.mine).map(r => (
                <ReviewCard key={r.id} options={options} canReport={data.reason !== "adult_only"}
                  r={r.mine && mine ? { ...r, comment: mine.comment ?? r.comment } : r}
                  waiting={r.mine && mine?.commentStatus === "pending"} />
              ))}
            </div>
          )}
        </>
      )}
    </Sheet>
  );
}

function MyReviewState({ mine }: { mine: MyReview }) {
  const text = mine.status === "hidden" ? "Your review isn't shown to other families."
    : mine.commentStatus === "pending" ? "Thank you! Your stars are counted, and your comment will show once NeverMiss has checked it."
    : mine.commentStatus === "hidden" ? "Your stars are counted. Your comment isn't shown to other families."
    : null;
  return text ? <div data-testid="review-mine-state" style={{ color: MUTED, fontFamily: FONT, fontSize: 15, marginTop: 12, lineHeight: 1.5 }}>{text}</div> : null;
}

function ReviewCard({ r, options, canReport, waiting = false }: { r: PublicReview; options: ReviewOptions; canReport: boolean; waiting?: boolean }) {
  const [reporting, setReporting] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const report = async (reason: ReportReason) => {
    try { await api.reviews.report(r.id, reason); setSent("Thank you. NeverMiss will take a look."); }
    catch (e) { setSent(e instanceof ApiError ? e.message : "That didn't send. Please try again."); }
    setReporting(false);
  };
  const mode = modeLabel(r.readingMode, options);
  return (
    <div data-testid="review-card" style={{ padding: "16px 18px", borderRadius: 18, background: "var(--lk-fill-050, rgba(255,255,255,0.05))", border: "1px solid var(--lk-line-150, rgba(255,255,255,0.15))" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <Stars value={r.stars} size={20} />
        <span style={{ color: MUTED, fontFamily: FONT, fontSize: 14, fontWeight: 800 }}><span style={{ color: "#22c55e" }}>✓</span> Verified reader{r.mine ? " (you)" : ""}</span>
        <span style={{ color: FAINT, fontFamily: FONT, fontSize: 14, marginLeft: "auto" }}>{when(r.updatedAt)}</span>
      </div>
      {(r.ageTier || mode) && (
        <div style={{ color: MUTED, fontFamily: FONT, fontSize: 14, fontWeight: 700, marginTop: 6 }}>
          {[r.ageTier ? `Ages ${r.ageTier}` : null, mode].filter(Boolean).join(" · ")}
        </div>
      )}
      {r.comment && <div style={{ color: INK, fontFamily: "Merriweather, serif", fontSize: 16, lineHeight: 1.6, marginTop: 8, whiteSpace: "pre-wrap" }}>{r.comment}</div>}
      {r.comment && waiting && <div data-testid="review-waiting" style={{ color: FAINT, fontFamily: FONT, fontSize: 13, fontWeight: 700, marginTop: 4 }}>Only you can see this until NeverMiss has checked it.</div>}
      {r.tags.length > 0 && <div style={{ color: MUTED, fontFamily: FONT, fontSize: 14, marginTop: 8 }}>{r.tags.join(" · ")}</div>}
      {!r.mine && canReport && (
        sent ? <div style={{ color: MUTED, fontFamily: FONT, fontSize: 14, marginTop: 10 }}>{sent}</div>
        : reporting ? (
          <div data-testid="review-report-choices" style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginTop: 10 }}>
            <span style={{ color: MUTED, fontFamily: FONT, fontSize: 15, fontWeight: 700 }}>What's wrong?</span>
            {([["privacy", "Shares private details"], ["abuse", "Unkind or rude"], ["spam", "Spam"], ["other", "Something else"]] as const).map(([k, l]) => (
              <Chip key={k} on={false} onClick={() => void report(k)}>{l}</Chip>
            ))}
            <button type="button" onClick={() => setReporting(false)} style={{ minHeight: 44, background: "none", border: "none", color: MUTED, fontFamily: FONT, fontSize: 15, fontWeight: 700, cursor: "pointer" }}>Cancel</button>
          </div>
        ) : (
          <button type="button" data-testid="review-report" onClick={() => setReporting(true)} style={{ minHeight: 44, marginTop: 4, padding: 0, background: "none", border: "none", color: FAINT, fontFamily: FONT, fontSize: 14, fontWeight: 700, cursor: "pointer", textDecoration: "underline" }}>Report review</button>
        )
      )}
    </div>
  );
}

/** Stars (required), then age, how they read it, quick tags and a comment (all optional). */
function ReviewForm({ bookId, title, options, initial, onDone, onSkip }: {
  bookId: string; title: string; options: ReviewOptions; initial: MyReview | null;
  onDone: (message: string | null) => void | Promise<void>; onSkip: () => void;
}) {
  const [stars, setStars] = useState(initial?.stars ?? 0);
  const [age, setAge] = useState<string | null>(initial?.ageTier ?? null);
  const [mode, setMode] = useState<ReadingMode | null>(initial?.readingMode ?? null);
  const [tags, setTags] = useState<string[]>(initial?.tags ?? []);
  const [comment, setComment] = useState(initial?.comment ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [askDelete, setAskDelete] = useState(false);
  const words = ["", "Not for us", "It was OK", "Good", "Very good", "We loved it"];
  const left = options.commentMax - comment.length;
  const changedComment = useMemo(() => comment.trim() !== (initial?.comment ?? ""), [comment, initial]);

  const submit = async () => {
    if (!stars) { setErr("Please tap 1 to 5 stars."); return; }
    setBusy(true); setErr(null);
    const body = { stars, ageTier: age, readingMode: mode, tags, comment: comment.trim() };
    try {
      let r;
      try { r = await api.reviews.save(bookId, body); }
      catch (e) {
        // The visit's reading was being saved at the same moment: once more.
        if (e instanceof ApiError && e.reason === "read_first") { await new Promise(res => setTimeout(res, 1500)); r = await api.reviews.save(bookId, body); }
        else throw e;
      }
      await onDone(r.review.commentStatus === "pending" && changedComment
        ? "Thank you! Your stars are counted, and your comment will show once NeverMiss has checked it."
        : "Thank you for your review!");
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "That didn't save. Please check the internet and try again.");
    } finally { setBusy(false); }
  };
  const remove = async () => {
    setBusy(true);
    try { await api.reviews.remove(bookId); await onDone("Your review was deleted."); }
    catch { setErr("That didn't delete. Please try again."); }
    finally { setBusy(false); setAskDelete(false); }
  };

  return (
    <div>
      <div style={{ fontFamily: SERIF, fontSize: 28, fontWeight: 700, color: INK, paddingRight: 56, lineHeight: 1.2 }}>How was {title}?</div>
      <div style={{ color: MUTED, fontFamily: FONT, fontSize: 16, marginTop: 6 }}>Your review helps other grandparents choose. Only the stars are needed.</div>

      <div role="radiogroup" aria-label="Stars" data-testid="review-stars" style={{ display: "flex", gap: 6, marginTop: 18, alignItems: "center", flexWrap: "wrap" }}>
        {[1, 2, 3, 4, 5].map(n => (
          <button key={n} type="button" role="radio" aria-checked={stars === n} aria-label={`${n} star${n === 1 ? "" : "s"}`} data-testid={`review-star-${n}`}
            onClick={() => { setStars(n); setErr(null); }}
            style={{ width: 64, height: 64, borderRadius: 16, border: "none", background: "transparent", cursor: "pointer", fontSize: 50, lineHeight: 1, color: n <= stars ? STAR_ON : STAR_OFF, touchAction: "manipulation", padding: 0 }}>★</button>
        ))}
        <span style={{ color: stars ? INK : FAINT, fontFamily: FONT, fontSize: 18, fontWeight: 800, marginLeft: 8 }}>{stars ? words[stars] : "Tap a star"}</span>
      </div>

      <div style={sectionLabel}>Good for ages</div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        {options.ages.map(a => <Chip key={a} on={age === a} onClick={() => setAge(age === a ? null : a)} testId={`review-age-${a}`}>{a}</Chip>)}
      </div>

      <div style={sectionLabel}>How did you read it?</div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        {options.modes.map(m => <Chip key={m.id} on={mode === m.id} onClick={() => setMode(mode === m.id ? null : m.id)} testId={`review-mode-${m.id}`}>{m.label}</Chip>)}
      </div>

      <div style={sectionLabel}>Quick tags</div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        {options.tags.map(t => <Chip key={t} on={tags.includes(t)} onClick={() => setTags(x => (x.includes(t) ? x.filter(y => y !== t) : [...x, t]))} testId={`review-tag-${t}`}>{t}</Chip>)}
      </div>

      <div style={sectionLabel}>A short comment</div>
      <textarea data-testid="review-comment" value={comment} maxLength={options.commentMax} onChange={e => setComment(e.target.value)} rows={4}
        placeholder="What did you enjoy? (optional)"
        style={{ width: "100%", boxSizing: "border-box", borderRadius: 16, padding: "14px 16px", background: "var(--lk-fill-060, rgba(255,255,255,0.06))", border: "1.5px solid var(--lk-line-250, rgba(255,255,255,0.25))", color: INK, fontFamily: FONT, fontSize: 17, lineHeight: 1.5, resize: "vertical" }} />
      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, color: FAINT, fontFamily: FONT, fontSize: 14, marginTop: 6 }}>
        <span>Please leave out names and anything about your grandchild. Comments show once NeverMiss has checked them.</span>
        <span style={{ flexShrink: 0, color: left < 40 ? ACCENT_T : FAINT }}>{left} left</span>
      </div>

      {err && <div role="alert" data-testid="review-error" style={{ color: "#ef4444", fontFamily: FONT, fontSize: 16, fontWeight: 700, marginTop: 14 }}>{err}</div>}
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginTop: 20 }}>
        <BigButton testId="review-submit" onClick={() => void submit()} disabled={busy || !stars}>{busy ? "Saving…" : initial ? "Save my review" : "Submit"}</BigButton>
        <BigButton testId="review-skip" ghost onClick={onSkip} disabled={busy}>{initial ? "Cancel" : "Skip"}</BigButton>
        {initial && !askDelete && <BigButton testId="review-delete" danger onClick={() => setAskDelete(true)} disabled={busy}>Delete my review</BigButton>}
        {initial && askDelete && <BigButton testId="review-delete-yes" danger onClick={() => void remove()} disabled={busy}>Yes, delete it</BigButton>}
      </div>
    </div>
  );
}

// ── The end-of-visit invitation ──────────────────────────────
const OFF_KEY = "nm_review_invite_off_v1";
function invitesOff(): Record<string, number> {
  try { return JSON.parse(localStorage.getItem(OFF_KEY) ?? "{}") as Record<string, number>; } catch { return {}; }
}
/** "Not now": this book isn't offered again on the end-of-visit card. */
export function dismissReviewInvite(bookId: string): void {
  try { localStorage.setItem(OFF_KEY, JSON.stringify({ ...invitesOff(), [bookId]: Date.now() })); } catch { /* not kept */ }
}

/**
 * Whether to invite a review after this visit: a real read (a few pages, or
 * a short book read to the end),
 * a book this grown-up hasn't reviewed or waved away, and the server agrees
 * they may (an adult account that read it).
 */
export function useReviewInvite(bookId: string | null, pagesRead: number, reachedEnd = false): boolean {
  const [ok, setOk] = useState(false);
  useEffect(() => {
    setOk(false);
    if (!bookId || (pagesRead < 4 && !(reachedEnd && pagesRead > 0)) || invitesOff()[bookId]) return;
    let alive = true;
    // The visit's reading is saved as the card opens: ask a moment later.
    const t = window.setTimeout(() => {
      api.reviews.forBook(bookId)
        .then(d => { if (alive) setOk(!d.mine && (d.canReview || d.reason === "read_first")); })
        .catch(() => {});
    }, 1200);
    return () => { alive = false; window.clearTimeout(t); };
  }, [bookId, pagesRead, reachedEnd]);
  return ok;
}
