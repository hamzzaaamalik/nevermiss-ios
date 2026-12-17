import { useLayoutEffect, useRef, useState, type CSSProperties, type InputHTMLAttributes, type ReactNode, type RefObject } from "react";
import { recallSignIn } from "./rememberedSignIn";

const NAVY = "var(--lk-navy, #1B2B4B)";
const AMBER = "var(--lk-accent, #C9922A)";
const AMBER_T = "var(--lk-accent-t, #C9922A)";
const CREAM = "var(--lk-ink, #F7F0E3)";
const FONT = "DM Sans, sans-serif";
const SERIF = "Playfair Display, serif";

const TERMS_URL = "https://nevermiss.family/data/NeverMiss_Terms_of_Use_v2%20(1).pdf";
const PRIVACY_URL = "https://nevermiss.family/data/NeverMiss_Privacy_Policy_v3.pdf";

/** Sign-up with an email that already has an account: the form then offers
 *  the way over to Log In, with the email carried across. */
export const EMAIL_TAKEN = "That email already has an account.";

export interface SignInDetails { displayName: string; firstName: string; lastName: string; email: string; password: string }
type Screen = "choose" | "signup" | "login";
type Field = keyof SignInDetails;

const NAMES = ["Nana", "Grandma", "Grandpa", "Papa"];
const looksLikeEmail = (v: string) => /^\S+@\S+\.\S+$/.test(v.trim());

/**
 * The grandparent's way in (Rick's Build 51 review). One question first,
 * Sign Up or Log In, then only the form that answer needs.
 */
export function GrandparentSignIn({ error, busy, initialName, onAuth, onLeave }: {
  error: string;
  busy: boolean;
  initialName: string;
  onAuth: (isLogin: boolean, d: SignInDetails) => Promise<void>;
  /** Back to "I'm a Grandparent / I'm a Grandchild". */
  onLeave?: () => void;
}) {
  const [remembered] = useState(recallSignIn);
  const [screen, setScreen] = useState<Screen>("choose");
  const [d, setD] = useState<SignInDetails>({ displayName: initialName, firstName: "", lastName: "", email: "", password: "" });
  const [problems, setProblems] = useState<Partial<Record<Field, string>>>({});
  const [showPassword, setShowPassword] = useState(false);
  // The last answer from the server stops applying once anything changes.
  const [errorStale, setErrorStale] = useState(true);
  const rootRef = useRef<HTMLDivElement>(null);
  const { w, h } = useSize(rootRef);
  const wide = w >= 860;
  const roomy = w >= 700;
  // A short screen (iPad mini, 1024 x 768) keeps the whole sign-up form in view.
  const tight = wide && h < 720;

  const go = (next: Screen, email?: string) => {
    setScreen(next);
    setProblems({});
    setErrorStale(true);
    setShowPassword(false);
    setD(v => ({ ...v, password: "", email: email ?? (next === "login" ? v.email || remembered?.email || "" : v.email) }));
    rootRef.current?.scrollTo({ top: 0 });
  };
  const set = (k: Field) => (value: string) => {
    setD(v => ({ ...v, [k]: value }));
    setProblems(p => (p[k] ? { ...p, [k]: undefined } : p));
    setErrorStale(true);
  };

  const submit = () => {
    if (busy) return;
    const isLogin = screen === "login";
    const p: Partial<Record<Field, string>> = {};
    if (!isLogin) {
      if (!d.displayName.trim()) p.displayName = "Tap a name, or type your own";
      if (!d.firstName.trim()) p.firstName = "Enter your first name";
      if (!d.lastName.trim()) p.lastName = "Enter your last name";
    }
    if (!d.email.trim()) p.email = "Enter your email";
    else if (!looksLikeEmail(d.email)) p.email = "That doesn't look like an email address";
    if (!d.password) p.password = isLogin ? "Enter your password" : "Choose a password";
    else if (!isLogin && d.password.length < 8) p.password = "Use at least 8 characters";
    setProblems(p);
    const first = (["displayName", "firstName", "lastName", "email", "password"] as const).find(k => p[k]);
    if (first) { rootRef.current?.querySelector<HTMLInputElement>(`[data-field="${first}"]`)?.focus(); return; }
    setErrorStale(false);
    void onAuth(isLogin, { ...d, displayName: d.displayName.trim(), firstName: d.firstName.trim(), lastName: d.lastName.trim(), email: d.email.trim() });
  };

  const shownError = errorStale || busy ? "" : error;
  const welcomeName = remembered?.name && d.email.trim().toLowerCase() === remembered.email.toLowerCase() ? remembered.name : "";

  return (
    <div ref={rootRef} className={`nm-kb-pad nm-si${tight ? " nm-si-tight" : ""}`} data-testid="nana-signin" data-screen={screen} style={{
      flex: 1, minHeight: 0, display: "flex", flexDirection: "column", overflow: "auto", position: "relative",
      backgroundColor: "var(--lk-bg, #0b172e)",
      backgroundImage: "radial-gradient(900px 520px at 82% -18%, var(--lk-accent-200, rgba(201,146,42,0.20)), transparent 70%), radial-gradient(700px 460px at -8% 112%, rgba(96,165,250,0.12), transparent 70%)",
      padding: wide ? "16px 28px" : "14px 18px 20px",
      boxSizing: "border-box",
    }}>
      <style>{CSS}</style>

      {(screen !== "choose" || onLeave) && (
        <button type="button" className="nm-si-back" style={wide ? { position: "absolute", left: 28, top: 18, zIndex: 1 } : undefined} disabled={busy} onClick={() => (screen === "choose" ? onLeave?.() : go("choose"))}>
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
          Back
        </button>
      )}

      {screen === "choose" ? (
        <div key="choose" style={{ margin: "auto", width: "100%", maxWidth: 940, display: "flex", flexDirection: "column", gap: roomy ? 30 : 20, padding: "8px 0 14px" }}>
          <div className="nm-si-in" style={{ textAlign: "center" }}>
            <h1 style={{ ...headline, fontSize: roomy ? 42 : 32 }}>Welcome to <span style={{ color: AMBER_T }}>NeverMiss</span></h1>
            <p style={{ ...sub, fontSize: roomy ? 20 : 17 }}>Reading together, across any distance</p>
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 22 }}>
            <ChoiceCard testId="choose-signup" tone="new" title="Sign Up" line="I'm new to NeverMiss" delay={0.06} tall={roomy} onClick={() => go("signup")} art={<NewStoryArt />} />
            <ChoiceCard
              testId="choose-login" tone="returning" title="Log In" line="I already have an account" delay={0.12} tall={roomy} onClick={() => go("login")} art={<KeyArt />}
              note={remembered ? remembered.email : undefined}
            />
          </div>
        </div>
      ) : (
        <div key={screen} style={{ margin: "auto", width: "100%", maxWidth: wide ? 1020 : 560, display: "flex", alignItems: "center", gap: wide ? 52 : 18, flexDirection: wide ? "row" : "column", padding: wide ? 0 : "8px 0 10px" }}>
          <div className="nm-si-in" style={{ flex: wide ? "1 1 0" : undefined, minWidth: 0, textAlign: wide ? "left" : "center" }}>
            {wide && <div className="nm-si-float" style={{ width: 132, height: 132, marginBottom: 18 }}>{screen === "signup" ? <NewStoryArt /> : <KeyArt />}</div>}
            <h1 style={{ ...headline, fontSize: wide ? 40 : 28, overflowWrap: "anywhere" }}>
              {screen === "signup" ? "Let's get you started" : welcomeName ? <>Welcome back, <span style={{ color: AMBER_T }}>{welcomeName}</span></> : "Welcome back"}
            </h1>
            {screen === "login"
              ? <p style={{ ...sub, fontSize: wide ? 19 : 16 }}>Log in and pick up where you left off.</p>
              : wide
                ? (
                  <ol style={{ listStyle: "none", margin: "20px 0 0", padding: 0, display: "flex", flexDirection: "column", gap: 14 }}>
                    {["Create your account", "Share your family code", "Read together"].map((t, i) => (
                      <li key={t} style={{ display: "flex", alignItems: "center", gap: 14, color: i === 0 ? CREAM : "var(--lk-ink-700, rgba(247,240,227,0.7))", fontFamily: FONT, fontSize: 18, fontWeight: i === 0 ? 700 : 500 }}>
                        <span aria-hidden style={{
                          flexShrink: 0, width: 34, height: 34, borderRadius: 999, display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: 16, fontWeight: 800,
                          ...(i === 0
                            ? { background: "linear-gradient(135deg, var(--lk-accent-hi, #f7c95d), var(--lk-accent, #C9922A))", color: NAVY }
                            : { border: "1.5px solid var(--lk-accent-450, rgba(201,146,42,0.45))", color: AMBER_T }),
                        }}>{i + 1}</span>
                        {t}
                      </li>
                    ))}
                  </ol>
                )
                : null}
          </div>

          <div className="nm-si-in" data-kb-scope data-kb-done={wide ? "left" : undefined} style={{
            animationDelay: "0.07s", flex: wide ? "0 0 520px" : undefined, width: wide ? undefined : "100%", boxSizing: "border-box",
            display: "flex", flexDirection: "column", gap: tight ? 11 : 14, padding: tight ? "18px 24px 16px" : wide ? "24px 26px 22px" : "20px 18px",
            backgroundColor: "var(--lk-fill-050, rgba(255,255,255,0.05))", border: "1px solid var(--lk-line-120, rgba(255,255,255,0.12))", borderRadius: 24,
            boxShadow: "0 24px 60px var(--lk-shadow-300, rgba(0,0,0,0.3)), inset 0 1px 0 var(--lk-glass-080, rgba(255,255,255,0.08))",
          }}>
            {screen === "signup" && (
              <>
                <TextField field="displayName" label="What do your grandchildren call you?" value={d.displayName} onChange={set("displayName")} problem={problems.displayName} placeholder="Type a name" autoFocus autoComplete="off" autoCapitalize="words">
                  <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                    {NAMES.map(n => {
                      const on = d.displayName.trim().toLowerCase() === n.toLowerCase();
                      return <button key={n} type="button" className="nm-si-chip" aria-pressed={on} onClick={() => set("displayName")(n)}>{n}</button>;
                    })}
                  </div>
                </TextField>
                <div style={{ display: "flex", gap: 12 }}>
                  <TextField field="firstName" label="First name" value={d.firstName} onChange={set("firstName")} problem={problems.firstName} autoComplete="given-name" autoCapitalize="words" />
                  <TextField field="lastName" label="Last name" value={d.lastName} onChange={set("lastName")} problem={problems.lastName} autoComplete="family-name" autoCapitalize="words" />
                </div>
              </>
            )}
            <TextField
              field="email" label="Email" type="email" value={d.email} onChange={set("email")} problem={problems.email}
              placeholder="name@example.com" autoFocus={screen === "login" && !d.email}
              autoComplete={screen === "login" ? "username" : "email"} autoCapitalize="none" autoCorrect="off" spellCheck={false} inputMode="email"
            />
            <TextField
              field="password" label="Password" type={showPassword ? "text" : "password"} value={d.password} onChange={set("password")} problem={problems.password}
              hint={screen === "signup" ? (d.password.length >= 8 ? "✓ That works" : "At least 8 characters") : undefined}
              autoFocus={screen === "login" && !!d.email}
              autoComplete={screen === "login" ? "current-password" : "new-password"} autoCapitalize="none" autoCorrect="off" spellCheck={false}
              action={
                <button type="button" className="nm-si-show" aria-label={showPassword ? "Hide password" : "Show password"} onClick={() => setShowPassword(v => !v)}>
                  {showPassword ? "Hide" : "Show"}
                </button>
              }
            />

            {shownError && (
              <div role="alert" style={{ padding: "12px 14px", borderRadius: 14, backgroundColor: "rgba(239,68,68,0.10)", border: "1px solid rgba(239,68,68,0.38)", color: "var(--lk-bad-t, #fca5a5)", fontFamily: FONT, fontSize: 16, lineHeight: 1.4, textAlign: "center" }}>
                {shownError}
                {shownError === EMAIL_TAKEN && screen === "signup" && (
                  <button type="button" className="nm-si-link" style={{ display: "block", margin: "2px auto 0" }} onClick={() => go("login", d.email)}>Log in with this email</button>
                )}
              </div>
            )}

            <button type="button" className="nm-si-cta" data-kb-submit data-testid="signin-submit" aria-busy={busy} disabled={busy} onClick={submit}>
              {busy && <span className="nm-si-spin" aria-hidden />}
              {busy ? (screen === "signup" ? "Creating your account…" : "Opening NeverMiss…") : screen === "signup" ? "Create Account" : "Log In"}
            </button>

            {/* Apple Guideline 5.1.1 + Privacy Policy v3 §11: the Terms and
                Privacy Policy are shown before an account is created. */}
            {screen === "signup" && (
              <div style={{ color: "var(--lk-ink-650, rgba(247,240,227,0.65))", fontFamily: FONT, fontSize: 14, lineHeight: 1.5, textAlign: "center" }}>
                By creating an account, you agree to our{" "}
                <a href={TERMS_URL} target="_blank" rel="noopener noreferrer" style={legal}>Terms of Use</a>{" "}and{" "}
                <a href={PRIVACY_URL} target="_blank" rel="noopener noreferrer" style={legal}>Privacy Policy</a>.
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** The size of this view (not the window: the side-by-side view gives each
 *  iPad half of it). The keyboard doesn't change it, so nothing jumps. */
function useSize(ref: RefObject<HTMLDivElement | null>): { w: number; h: number } {
  const [size, setSize] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }));
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setSize(v => (v.w === el.offsetWidth && v.h === el.offsetHeight ? v : { w: el.offsetWidth, h: el.offsetHeight }));
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return size;
}

function ChoiceCard({ tone, title, line, note, art, delay, tall, testId, onClick }: {
  tone: "new" | "returning"; title: string; line: string; note?: string; art: ReactNode; delay: number; tall: boolean; testId: string; onClick: () => void;
}) {
  return (
    <button type="button" data-testid={testId} className={`nm-si-card nm-si-in nm-si-${tone}`} onClick={onClick} style={{ animationDelay: `${delay}s`, minHeight: tall ? 330 : 230, padding: tall ? "30px 26px" : "20px 18px" }}>
      <span aria-hidden style={{ width: tall ? 124 : 88, height: tall ? 124 : 88, display: "block" }}>{art}</span>
      <span style={{ color: CREAM, fontFamily: SERIF, fontSize: tall ? 40 : 32, fontWeight: 700, lineHeight: 1.1 }}>{title}</span>
      <span style={{ color: "var(--lk-ink-820, rgba(247,240,227,0.82))", fontFamily: FONT, fontSize: tall ? 19 : 17, fontWeight: 500, lineHeight: 1.35 }}>{line}</span>
      {note && (
        <span data-testid="remembered-email" style={{
          maxWidth: "100%", boxSizing: "border-box", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", padding: "7px 16px", borderRadius: 999,
          background: "var(--lk-fill-080, rgba(255,255,255,0.08))", border: "1px solid var(--lk-line-160, rgba(255,255,255,0.16))",
          color: CREAM, fontFamily: FONT, fontSize: 16, fontWeight: 600,
        }}>{note}</span>
      )}
    </button>
  );
}

function TextField({ field, label, value, onChange, problem, hint, action, children, ...input }: {
  field: Field; label: string; value: string; onChange: (v: string) => void; problem?: string; hint?: string; action?: ReactNode; children?: ReactNode;
} & Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange">) {
  const id = `nm-si-${field}`;
  const note = problem ?? hint;
  return (
    <div style={{ flex: 1, minWidth: 0 }}>
      <label htmlFor={id} style={{ display: "block", marginBottom: 6, color: "var(--lk-ink-850, rgba(247,240,227,0.85))", fontFamily: FONT, fontSize: 16, fontWeight: 600 }}>{label}</label>
      <div style={{ position: "relative" }}>
        <input
          {...input} id={id} name={field} data-field={field} className="nm-si-input" value={value} onChange={e => onChange(e.target.value)}
          aria-invalid={!!problem} aria-describedby={note ? `${id}-note` : undefined} style={action ? { paddingRight: 84 } : undefined}
        />
        {action}
      </div>
      {children}
      {note && <div id={`${id}-note`} style={{ marginTop: 6, color: problem ? "var(--lk-bad-t, #fca5a5)" : "var(--lk-ink-650, rgba(247,240,227,0.65))", fontFamily: FONT, fontSize: 15, fontWeight: problem ? 600 : 500 }}>{note}</div>}
    </div>
  );
}

/* ── Pictures ─────────────────────────────────────────────── */

/** An open book with its first star rising: a new story. */
function NewStoryArt() {
  return (
    <svg viewBox="0 0 120 120" width="100%" height="100%" aria-hidden>
      <defs>
        <linearGradient id="si-cover" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#E9A93A" /><stop offset="1" stopColor="#B4701A" /></linearGradient>
        <linearGradient id="si-page" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#FFFBF0" /><stop offset="1" stopColor="#F0DFBC" /></linearGradient>
        <radialGradient id="si-glow"><stop offset="0" stopColor="#FFE9A8" stopOpacity="0.75" /><stop offset="1" stopColor="#FFE9A8" stopOpacity="0" /></radialGradient>
      </defs>
      <circle cx="60" cy="42" r="40" fill="url(#si-glow)" />
      <path d="M10 60 q25-9 50 4 q25-13 50-4 v42 q-25-8-50 5 q-25-13-50-5 z" fill="url(#si-cover)" />
      <path d="M16 56 q23-8 44 5 v42 q-21-12-44-5 z" fill="url(#si-page)" />
      <path d="M104 56 q-23-8-44 5 v42 q21-12 44-5 z" fill="url(#si-page)" />
      <path d="M60 61 v42" stroke="#C9A66B" strokeWidth="1.6" opacity="0.7" />
      <path d="M25 68 q13-3 26 3 M25 78 q13-3 26 3 M25 88 q10-2 18 1 M95 68 q-13-3-26 3 M95 78 q-13-3-26 3 M95 88 q-10-2-18 1" fill="none" stroke="#B98E4E" strokeWidth="2.4" strokeLinecap="round" opacity="0.55" />
      <path d="M60 10 l6.6 13.4 14.8 2.1 -10.7 10.4 2.5 14.7 -13.2-6.9 -13.2 6.9 2.5-14.7 -10.7-10.4 14.8-2.1 z" fill="#FFD45E" stroke="#FFF3C9" strokeWidth="1.8" strokeLinejoin="round" />
      <g fill="#FFE9A8"><circle cx="26" cy="30" r="2.6" /><circle cx="97" cy="22" r="2.2" /><circle cx="92" cy="44" r="3" /><circle cx="33" cy="47" r="1.8" /></g>
    </svg>
  );
}

/** A key with a heart: your own way back in. */
function KeyArt() {
  return (
    <svg viewBox="0 0 120 120" width="100%" height="100%" aria-hidden>
      <defs>
        <linearGradient id="si-key" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#FFE08A" /><stop offset="0.5" stopColor="#E9AE3F" /><stop offset="1" stopColor="#B4701A" /></linearGradient>
        <radialGradient id="si-keyglow"><stop offset="0" stopColor="#BFDBFE" stopOpacity="0.55" /><stop offset="1" stopColor="#BFDBFE" stopOpacity="0" /></radialGradient>
      </defs>
      <circle cx="56" cy="52" r="50" fill="url(#si-keyglow)" />
      <g transform="rotate(-42 60 60)">
        <path d="M54 54 h12 v46 a6 6 0 0 1-12 0 z" fill="url(#si-key)" />
        <path d="M65 78 h13 a3 3 0 0 1 3 3 v3 a3 3 0 0 1-3 3 h-13 z M65 92 h9 a3 3 0 0 1 3 3 v3 a3 3 0 0 1-3 3 h-9 z" fill="url(#si-key)" />
        <circle cx="60" cy="33" r="27" fill="url(#si-key)" />
        <circle cx="60" cy="33" r="20" fill="#16294C" />
        <path d="M57 55 v44" stroke="#FFF3C9" strokeWidth="2.2" strokeLinecap="round" opacity="0.65" />
      </g>
      <path transform="translate(42 40)" d="M0 12 C-15 2 -12 -10 -5.5 -10 C-2 -10 0 -7 0 -5 C0 -7 2 -10 5.5 -10 C12 -10 15 2 0 12 z" fill="#F58A8A" />
      <g fill="#FFE9A8"><circle cx="98" cy="30" r="3" /><circle cx="86" cy="16" r="2" /><circle cx="22" cy="88" r="2.6" /></g>
    </svg>
  );
}

const headline: CSSProperties = { margin: 0, color: CREAM, fontFamily: SERIF, fontWeight: 700, lineHeight: 1.15 };
const sub: CSSProperties = { margin: "10px 0 0", color: "var(--lk-ink-750, rgba(247,240,227,0.75))", fontFamily: FONT, fontWeight: 500, lineHeight: 1.4 };
const legal: CSSProperties = { color: AMBER_T, textDecoration: "underline" };

const CSS = `
  @keyframes nm-si-rise { from { opacity: 0; transform: translateY(16px); } to { opacity: 1; transform: none; } }
  @keyframes nm-si-float { 0%,100% { transform: translateY(0); } 50% { transform: translateY(-7px); } }
  @keyframes nm-si-turn { to { transform: rotate(360deg); } }
  .nm-si button { touch-action: manipulation; -webkit-tap-highlight-color: transparent; }
  .nm-si-in { animation: nm-si-rise 0.5s cubic-bezier(0.22,1,0.36,1) both; }
  .nm-si-float { animation: nm-si-float 4.5s ease-in-out infinite; filter: drop-shadow(0 12px 22px var(--lk-accent-280, rgba(201,146,42,0.28))); }
  .nm-si-back { align-self: flex-start; flex-shrink: 0; display: inline-flex; align-items: center; gap: 6px; min-height: 46px; padding: 0 20px 0 14px; border-radius: 999px;
    background: var(--lk-fill-060, rgba(255,255,255,0.06)); border: 1.5px solid var(--lk-accent-450, rgba(201,146,42,0.45)); color: ${AMBER_T}; font: 700 17px ${FONT}; cursor: pointer; }
  .nm-si-back:disabled { opacity: 0.5; cursor: default; }
  .nm-si-card { flex: 1 1 280px; min-width: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; box-sizing: border-box; border-radius: 28px; text-align: center; cursor: pointer; transition: scale 160ms ease, box-shadow 200ms ease; }
  .nm-si-card:active { scale: 0.98; }
  .nm-si-new { background: linear-gradient(145deg, var(--lk-accent-hi-180, rgba(247,201,93,0.18)) 0%, var(--lk-accent-320, rgba(201,146,42,0.32)) 100%); border: 2px solid var(--lk-accent-hi-550, rgba(247,201,93,0.55)); box-shadow: 0 16px 44px var(--lk-accent-250, rgba(201,146,42,0.25)), inset 0 1px 0 var(--lk-glass-180, rgba(255,255,255,0.18)); }
  .nm-si-returning { background: linear-gradient(145deg, rgba(96,165,250,0.16) 0%, rgba(59,130,246,0.28) 100%); border: 2px solid rgba(96,165,250,0.55); box-shadow: 0 16px 44px rgba(59,130,246,0.22), inset 0 1px 0 var(--lk-glass-180, rgba(255,255,255,0.18)); }
  .nm-si-cta { display: flex; align-items: center; justify-content: center; gap: 12px; width: 100%; min-height: 60px; border: none; border-radius: 999px; color: ${NAVY}; font: 800 21px ${FONT}; cursor: pointer;
    background: linear-gradient(135deg, var(--lk-accent-hi, #f7c95d) 0%, var(--lk-accent, #C9922A) 60%, var(--lk-accent-2, #d97706) 100%); box-shadow: 0 12px 30px var(--lk-accent-400, rgba(201,146,42,0.4)), inset 0 1px 0 var(--lk-glass-350, rgba(255,255,255,0.35)); transition: scale 160ms ease, opacity 160ms ease; }
  .nm-si-cta:active { scale: 0.985; }
  .nm-si-cta:disabled { opacity: 0.8; cursor: default; }
  .nm-si-spin { width: 20px; height: 20px; border-radius: 999px; border: 3px solid currentColor; border-top-color: transparent; animation: nm-si-turn 0.8s linear infinite; }
  .nm-si-input { width: 100%; height: 54px; box-sizing: border-box; padding: 0 16px; border-radius: 14px; border: 1.5px solid var(--lk-line-200, rgba(255,255,255,0.2)); background: var(--lk-fill-070, rgba(255,255,255,0.07)); color: ${CREAM}; caret-color: ${AMBER}; font: 500 19px ${FONT}; outline: none; -webkit-appearance: none; appearance: none; transition: border-color 160ms ease, box-shadow 160ms ease; }
  .nm-si-tight .nm-si-input { height: 50px; }
  .nm-si-tight .nm-si-cta { min-height: 56px; }
  .nm-si-input::placeholder { color: var(--lk-ink-400, rgba(247,240,227,0.4)); }
  .nm-si-input:focus { border-color: ${AMBER}; box-shadow: 0 0 0 4px var(--lk-accent-200, rgba(201,146,42,0.2)); }
  .nm-si-input[aria-invalid="true"] { border-color: #ef4444; }
  .nm-si-input:-webkit-autofill { -webkit-text-fill-color: ${CREAM}; transition: background-color 99999s; }
  .nm-si-show { position: absolute; right: 6px; top: 6px; bottom: 6px; min-width: 70px; border: none; border-radius: 10px; background: var(--lk-fill-080, rgba(255,255,255,0.08)); color: ${AMBER_T}; font: 700 16px ${FONT}; cursor: pointer; }
  .nm-si-chip { flex: 1 1 0; min-width: 0; min-height: 44px; padding: 0 6px; border-radius: 999px; border: 1.5px solid var(--lk-accent-450, rgba(201,146,42,0.45)); background: transparent; color: var(--lk-ink-850, rgba(247,240,227,0.85)); font: 600 16px ${FONT}; cursor: pointer; transition: background 160ms ease; }
  .nm-si-chip[aria-pressed="true"] { border-color: transparent; background: linear-gradient(135deg, var(--lk-accent-hi, #f7c95d), var(--lk-accent, #C9922A)); color: ${NAVY}; font-weight: 800; }
  .nm-si-link { border: none; background: none; color: ${AMBER_T}; min-height: 44px; padding: 0 12px; font: 700 17px ${FONT}; text-decoration: underline; text-underline-offset: 4px; cursor: pointer; }
  @media (prefers-reduced-motion: reduce) { .nm-si-in, .nm-si-float { animation: none; } }
`;
