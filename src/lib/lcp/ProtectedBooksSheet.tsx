// "Protected books (test)" (Build 53): add an LCP licence file on this iPad,
// unlock it with its passphrase, remove it. Grown-ups only, behind the test
// switch. The same licence file is added on each iPad that reads the book.
import { useEffect, useState } from "react";
import { BigButton, Sheet } from "../reviews/BookReviews";
import { NeverMissLCP } from "./plugin";
import {
  lockProtectedBooks, onAddProgress, protectedBookId, refreshProtectedBooks, removeProtectedBook,
  setLcpTestOn, unlockProblem, unlockProtectedBook, useProtectedBooks,
} from "./protectedBooks";

const FONT = "DM Sans, sans-serif";
const INK = "var(--lk-ink, #F7F0E3)";
const MUTED = "var(--lk-ink-650, rgba(247,240,227,0.65))";
const ACCENT_T = "var(--lk-accent-t, #f7c95d)";

export function ProtectedBooksSheet({ onClose, onUnlocked }: {
  onClose: () => void;
  /** A book was unlocked here: the app adds its pages to the Library. */
  onUnlocked: (bookId: string, raw: Record<string, unknown>) => void;
}) {
  const st = useProtectedBooks();
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null);
  const [asking, setAsking] = useState<{ bookId: string; title: string } | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);

  useEffect(() => { void refreshProtectedBooks(); }, []);

  const unlock = async (bookId: string, title: string) => {
    setBusy(bookId); setNote(null);
    const r = await unlockProtectedBook(bookId);
    setBusy(null);
    if (r.ok) { onUnlocked(bookId, r.raw); setNote({ text: `“${title}” is ready to read in the Library.` }); return; }
    if (r.reason === "passphrase") { setAsking({ bookId, title }); return; }
    setNote({ text: unlockProblem(r), bad: true });
  };

  const add = async () => {
    setNote(null); setBusy("add"); setProgress(null);
    const stop = onAddProgress(p => setProgress(p));
    let r: Awaited<ReturnType<typeof NeverMissLCP.addLicense>>;
    try { r = await NeverMissLCP.addLicense(); }
    catch (e) { r = { ok: false, reason: "other", message: e instanceof Error ? e.message : String(e) }; }
    stop(); setBusy(null); setProgress(null);
    if (!r.ok) {
      if (r.reason !== "cancelled") setNote({ text: unlockProblem(r), bad: true });
      return;
    }
    await refreshProtectedBooks();
    lockProtectedBooks(protectedBookId(r.book.id));
    // Straight on to the passphrase, so the book is ready to read.
    await unlock(protectedBookId(r.book.id), r.book.title);
  };

  if (asking) {
    return (
      <PassphraseSheet
        bookId={asking.bookId}
        title={asking.title}
        onClose={() => setAsking(null)}
        onUnlocked={raw => { onUnlocked(asking.bookId, raw); setAsking(null); setNote({ text: `“${asking.title}” is ready to read in the Library.` }); }}
      />
    );
  }

  return (
    <Sheet onClose={onClose} testId="lcp-sheet" label="Protected books (test)">
      <div style={{ fontFamily: "Playfair Display, serif", fontSize: 28, fontWeight: 700, color: INK, paddingRight: 56 }}>Protected books (test)</div>
      <div style={{ color: MUTED, fontFamily: FONT, fontSize: 16, lineHeight: 1.55, marginTop: 8 }}>
        {st.library === "standin"
          ? "Browser stand-in: opens NeverMiss's own test files only."
          : "Books locked with Readium LCP, using EDRLab's test library: only EDRLab's test books open."}
        {" "}Add the same licence file on each iPad that reads the book. Families don't see this.
      </div>

      {st.library === null ? (
        <div data-testid="lcp-unavailable" style={{ marginTop: 18, color: INK, fontFamily: FONT, fontSize: 17 }}>
          This build can't open protected books.
        </div>
      ) : (
        <>
          <div data-testid="lcp-books" style={{ display: "grid", gap: 10, marginTop: 18 }}>
            {st.books.length === 0 && <div style={{ color: MUTED, fontFamily: FONT, fontSize: 16 }}>No protected books on this iPad yet.</div>}
            {st.books.map(b => {
              const id = protectedBookId(b.id);
              const ready = !!st.ready[id];
              return (
                <div key={b.id} data-testid="lcp-book" style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", padding: "14px 16px", borderRadius: 16, background: "var(--lk-fill-050, rgba(255,255,255,0.05))", border: "1px solid var(--lk-line-150, rgba(255,255,255,0.15))" }}>
                  <span aria-hidden style={{ fontSize: 24 }}>🔒</span>
                  <div style={{ flex: "1 1 220px", minWidth: 0 }}>
                    <div style={{ color: INK, fontFamily: FONT, fontSize: 18, fontWeight: 800 }}>{b.title}</div>
                    <div style={{ color: MUTED, fontFamily: FONT, fontSize: 14 }}>
                      {[b.author, ready ? "Ready to read" : "Locked"].filter(Boolean).join(" · ")}
                    </div>
                  </div>
                  {!ready && <BigButton testId="lcp-unlock" disabled={!!busy} onClick={() => void unlock(id, b.title)}>{busy === id ? "Opening…" : "Unlock"}</BigButton>}
                  {confirmRemove === b.id ? (
                    <>
                      <BigButton testId="lcp-remove-yes" danger onClick={() => { setConfirmRemove(null); void removeProtectedBook(id); }}>Remove</BigButton>
                      <BigButton ghost onClick={() => setConfirmRemove(null)}>Keep</BigButton>
                    </>
                  ) : (
                    <BigButton testId="lcp-remove" ghost disabled={!!busy} onClick={() => setConfirmRemove(b.id)}>Remove…</BigButton>
                  )}
                </div>
              );
            })}
          </div>
          {note && (
            <div data-testid="lcp-note" role="status" style={{ marginTop: 16, padding: "12px 16px", borderRadius: 14, background: note.bad ? "rgba(239,68,68,0.12)" : "rgba(34,197,94,0.12)", border: `1px solid ${note.bad ? "rgba(239,68,68,0.45)" : "rgba(34,197,94,0.4)"}`, color: INK, fontFamily: FONT, fontSize: 16, fontWeight: 700, lineHeight: 1.5 }}>{note.text}</div>
          )}
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center", marginTop: 20 }}>
            <BigButton testId="lcp-add" disabled={!!busy} onClick={() => void add()}>
              {busy === "add" ? (progress != null && progress >= 0 ? `Downloading ${Math.round(progress * 100)}%` : "Adding…") : "＋ Add a licence file"}
            </BigButton>
          </div>
        </>
      )}
      <div style={{ marginTop: 26, borderTop: "1px solid var(--lk-line-100, rgba(255,255,255,0.1))", paddingTop: 14 }}>
        <button type="button" data-testid="lcp-switch-off" onClick={() => { lockProtectedBooks(); setLcpTestOn(false); onClose(); }} style={{ minHeight: 44, padding: 0, background: "none", border: "none", color: MUTED, fontFamily: FONT, fontSize: 15, fontWeight: 700, cursor: "pointer", textDecoration: "underline" }}>
          Hide protected books again
        </button>
      </div>
    </Sheet>
  );
}

/** Asks for a book's passphrase once per iPad (Readium keeps it, hashed, in the keychain). */
export function PassphraseSheet({ bookId, title, onClose, onUnlocked }: {
  bookId: string; title: string; onClose: () => void; onUnlocked: (raw: Record<string, unknown>) => void;
}) {
  const [value, setValue] = useState("");
  const [hint, setHint] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // The hint comes with the first try (no passphrase yet).
  useEffect(() => {
    let alive = true;
    void unlockProtectedBook(bookId).then(r => {
      if (!alive) return;
      if (r.ok) { onUnlocked(r.raw); return; }
      if (r.reason === "passphrase") setHint(r.hint ?? "");
      else setProblem(unlockProblem(r));
    });
    return () => { alive = false; };
  }, [bookId]); // eslint-disable-line react-hooks/exhaustive-deps

  const submit = async () => {
    if (!value.trim() || busy) return;
    setBusy(true); setProblem(null);
    const r = await unlockProtectedBook(bookId, value);
    setBusy(false);
    if (r.ok) { onUnlocked(r.raw); return; }
    if (r.reason === "passphrase") { setProblem("That passphrase didn't work. Please check it and try again."); if (r.hint) setHint(r.hint); return; }
    setProblem(unlockProblem(r));
  };

  return (
    <Sheet onClose={onClose} testId="lcp-passphrase" label={`Unlock ${title}`}>
      <div style={{ fontFamily: "Playfair Display, serif", fontSize: 26, fontWeight: 700, color: INK, paddingRight: 56 }}>Unlock “{title}”</div>
      <div style={{ color: MUTED, fontFamily: FONT, fontSize: 16, lineHeight: 1.55, marginTop: 8 }}>
        Type the passphrase from the shop that sold this book. It's asked once on this iPad.
      </div>
      {hint && (
        <div data-testid="lcp-hint" style={{ marginTop: 14, color: INK, fontFamily: FONT, fontSize: 16 }}>
          <span style={{ color: ACCENT_T, fontWeight: 800 }}>Hint: </span>{hint}
        </div>
      )}
      <form onSubmit={e => { e.preventDefault(); void submit(); }} style={{ marginTop: 16, display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
        <input
          data-testid="lcp-passphrase-input"
          type="password" autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false}
          value={value} onChange={e => setValue(e.target.value)} placeholder="Passphrase" aria-label="Passphrase"
          style={{ flex: "1 1 260px", minHeight: 56, padding: "0 18px", borderRadius: 16, boxSizing: "border-box", background: "var(--lk-fill-060, rgba(255,255,255,0.06))", border: "1.5px solid var(--lk-line-250, rgba(255,255,255,0.25))", color: INK, fontFamily: FONT, fontSize: 19 }}
        />
        <BigButton testId="lcp-passphrase-submit" disabled={busy || !value.trim()} onClick={() => void submit()}>{busy ? "Unlocking…" : "Unlock"}</BigButton>
      </form>
      {problem && <div data-testid="lcp-passphrase-problem" role="alert" style={{ marginTop: 14, color: "#ef4444", fontFamily: FONT, fontSize: 16, fontWeight: 700 }}>{problem}</div>}
    </Sheet>
  );
}
