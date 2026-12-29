import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, PhoneOff, Users, X as XIcon } from "lucide-react";
import { useVideoSession } from "../video/VideoSessionProvider";
import { READING_THEMES, READING_THEME_LABEL, type ReadingTheme } from "../reading/themes";
import { openProtectedBooksSheet, setLcpTestOn, useProtectedBooks } from "../lcp/protectedBooks";
import { APP_BUILD } from "../build";

const NAVY = "var(--lk-navy, #1B2B4B)";
const AMBER = "var(--lk-accent, #C9922A)";
const AMBER_T = "var(--lk-accent-t, #C9922A)";  // amber used as text
const CREAM = "var(--lk-ink, #F7F0E3)";
const FONT = "DM Sans, sans-serif";

export type PointerMode = "finger" | "ruler" | "off";

export interface MenuPanel {
  title: string;
  /** `close` shuts the whole drawer (use after an action that navigates). */
  render: (close: () => void) => ReactNode;
}

export interface MenuItem {
  key: string;
  label: string;
  sublabel?: string;
  icon: ReactNode;
  onClick?: () => void;
  /** Opens an in-drawer panel ("‹ Menu" returns to the list). */
  panel?: MenuPanel;
  active?: boolean;
  destructive?: boolean;
  divider?: never;
}
export interface MenuDivider { divider: true; key: string; label?: string }
/** A control drawn right in the list instead of a row, e.g. the page
 *  slider under Chapters & Pages (Rick's Dec 10 ask). `close` shuts the
 *  drawer. */
export interface MenuInline { key: string; inline: (close: () => void) => ReactNode }
export type MenuEntry = MenuItem | MenuDivider | MenuInline;
const isInline = (en: MenuEntry): en is MenuInline => "inline" in en;

/**
 * Close an open menu after `ms` without a touch inside it. Used on the
 * child's iPad (Rick's Build 33): a young child alone may not know how
 * to close a menu, and the dimmed backdrop stays up until someone does.
 */
export function useIdleAutoClose(open: boolean, onClose: () => void, ms: number | undefined, ref: React.RefObject<HTMLElement | null>) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open || !ms) return;
    let t = window.setTimeout(() => closeRef.current(), ms);
    const bump = (e: Event) => {
      if (!ref.current || !ref.current.contains(e.target as Node)) return;
      window.clearTimeout(t);
      t = window.setTimeout(() => closeRef.current(), ms);
    };
    document.addEventListener("pointerdown", bump, true);
    document.addEventListener("touchmove", bump, { capture: true, passive: true });
    document.addEventListener("scroll", bump, true);
    return () => {
      window.clearTimeout(t);
      document.removeEventListener("pointerdown", bump, true);
      document.removeEventListener("touchmove", bump, true);
      document.removeEventListener("scroll", bump, true);
    };
  }, [open, ms, ref]);
}

const headerBtn: React.CSSProperties = {
  minWidth: 44, height: 44, borderRadius: 999,
  background: "var(--lk-fill-060, rgba(255,255,255,0.06))",
  border: "1px solid var(--lk-line-160, rgba(255,255,255,0.16))",
  color: CREAM,
  display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 4,
  cursor: "pointer", padding: "0 12px",
  fontFamily: FONT, fontSize: 15, fontWeight: 700,
  touchAction: "manipulation",
};

/**
 * Right-side Menu drawer (Master Plan §4). Header is fixed: "← Back" moves
 * one screen backward (hidden when there's nowhere to go), "×" only
 * closes the drawer. Sub-panels open inside the drawer with "‹ Menu".
 * End Call is pinned to the bottom so Nana never scrolls to find it.
 */
/** iPad mini height and below: Rick's Build 39 E2, Reading Setup sat
 *  under End Call and needed a scroll. The iPad Pro (834) keeps the roomy
 *  rows. */
function useShortScreen(limit = 800): boolean {
  const [short, setShort] = useState(() => typeof window !== "undefined" && window.innerHeight < limit);
  useEffect(() => {
    const on = () => setShort(window.innerHeight < limit);
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, [limit]);
  return short;
}

export function MenuDrawer({
  open,
  onClose,
  entries,
  autoCloseMs,
  onBack,
  onEndCall,
  switchTargets = [],
  onSwitchTo,
}: {
  open: boolean;
  onClose: () => void;
  entries: MenuEntry[];
  autoCloseMs?: number;
  /** One meaningful screen back. Omit when there is nowhere to go. */
  onBack?: () => void;
  /** Pinned red End Visit (Nana, while a visit is live). */
  onEndCall?: () => void;
  /** Nana, mid-visit: the other grandchildren, to switch to while the call
   *  keeps going (Rick's Build 41 review). Pinned beside End Visit, so the
   *  visit's two controls sit together, apart from Sign Out. */
  switchTargets?: Array<{ id: string; name: string }>;
  onSwitchTo?: (childId: string) => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  // Remember which panel is open, not a copy of it: the panel is drawn
  // from the current entries, so a choice lights up the moment it's
  // tapped (Rick's Build 36 #4) and live values like the page stay fresh.
  const [panelKey, setPanelKey] = useState<string | null>(null);
  const panel: MenuPanel | null = panelKey
    ? entries.find((en): en is MenuItem => !isInline(en) && !("divider" in en) && en.key === panelKey)?.panel ?? null
    : null;
  const setPanel = (p: { key: string } | null) => setPanelKey(p ? p.key : null);
  const compact = useShortScreen();
  const [choosing, setChoosing] = useState(false);
  useIdleAutoClose(open, onClose, autoCloseMs, panelRef);
  useEffect(() => { if (!open) { setPanelKey(null); setChoosing(false); } }, [open]);
  const canSwitch = !!onSwitchTo && switchTargets.length > 0;
  if (!open) return null;
  return (
    <>
      <style>{`
        @keyframes nm-drawer-slide { from { transform: translateX(100%); opacity: 0.4; } to { transform: translateX(0); opacity: 1; } }
        .nm-menu-row:active { transform: scale(0.985); }
      `}</style>
      <div
        onClick={onClose}
        aria-hidden
        style={{
          position: "absolute", inset: 0, zIndex: 60,
          backgroundColor: "var(--lk-deep-550, rgba(8,15,30,0.55))",
          backdropFilter: "blur(2px)",
          animation: "phase-intro-fade 0.2s ease-out",
        }}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Menu"
        data-testid="menu-drawer"
        style={{
          position: "absolute", top: 0, right: 0, bottom: 0,
          width: "min(380px, 90%)",
          zIndex: 70,
          background: "linear-gradient(180deg, var(--lk-n-14223e, #14223e) 0%, var(--lk-bg, #0b172e) 100%)",
          borderLeft: "1px solid var(--lk-accent-350, rgba(201,146,42,0.35))",
          boxShadow: "-8px 0 32px var(--lk-shadow-650, rgba(0,0,0,0.65))",
          display: "flex", flexDirection: "column",
          animation: "nm-drawer-slide 0.24s cubic-bezier(0.22,1,0.36,1)",
        }}
      >
        {/* Fixed header: ← Back · MENU · × */}
        <div style={{
          display: "grid", gridTemplateColumns: "1fr auto 1fr", alignItems: "center",
          padding: "12px 12px 10px", gap: 8, flexShrink: 0,
          borderBottom: "1px solid var(--lk-line-080, rgba(255,255,255,0.08))",
        }}>
          <div style={{ justifySelf: "start" }}>
            {panel ? (
              <button type="button" onClick={() => setPanel(null)} style={headerBtn} aria-label="Back to Menu">
                <ChevronLeft size={20} strokeWidth={2.4} aria-hidden /> Menu
              </button>
            ) : onBack ? (
              <button type="button" onClick={() => { onBack(); onClose(); }} style={headerBtn} aria-label="Go back one screen">
                <span aria-hidden style={{ fontSize: 18, lineHeight: 1 }}>←</span> Back
              </button>
            ) : null}
          </div>
          <span style={{
            color: AMBER_T, fontFamily: FONT, fontSize: panel ? 15 : 13, fontWeight: 800,
            letterSpacing: panel ? "0.02em" : "0.16em", textTransform: panel ? "none" : "uppercase",
            whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", maxWidth: 170,
          }}>
            {panel ? panel.title : "Menu"}
          </span>
          <button type="button" onClick={onClose} aria-label="Close menu" style={{ ...headerBtn, justifySelf: "end", width: 44, padding: 0 }}>
            <XIcon size={20} strokeWidth={2.4} aria-hidden />
          </button>
        </div>

        {/* Scrolling list (or the open panel) */}
        <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "8px 12px 12px", WebkitOverflowScrolling: "touch" }}>
          {panel ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 14, paddingTop: 6 }}>
              {panel.render(onClose)}
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: compact ? 2 : 4 }}>
              {entries.map((entry) => {
                if (isInline(entry)) return <div key={entry.key}>{entry.inline(onClose)}</div>;
                if ("divider" in entry) {
                  return (
                    <div key={entry.key} style={{ margin: compact ? "7px 6px 2px" : "12px 6px 4px", lineHeight: compact ? 1.3 : undefined }}>
                      {entry.label && (
                        <span style={{ color: "var(--lk-accent-t-850, rgba(201,146,42,0.85))", fontFamily: FONT, fontSize: 12, fontWeight: 800, letterSpacing: "0.14em", textTransform: "uppercase" }}>
                          {entry.label}
                        </span>
                      )}
                    </div>
                  );
                }
                return (
                  <MenuRow
                    key={entry.key}
                    entry={entry}
                    compact={compact}
                    onActivate={() => {
                      if (entry.panel) { setPanel(entry); return; }
                      entry.onClick?.();
                      onClose();
                    }}
                  />
                );
              })}
            </div>
          )}
        </div>

        {/* Pinned visit controls (Master Plan §4): Switch to another
            grandchild (the call keeps going) and End Visit, side by side. */}
        {(onEndCall || canSwitch) && !panel && (
          <div style={{ flexShrink: 0, padding: compact ? "8px 12px 10px" : "10px 12px 14px", borderTop: "1px solid var(--lk-line-080, rgba(255,255,255,0.08))" }}>
            {choosing ? (
              <div data-testid="menu-switch-choose" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {switchTargets.map(c => (
                  <button
                    key={c.id}
                    type="button"
                    data-testid={`menu-switch-${c.id}`}
                    onClick={() => { onSwitchTo?.(c.id); onClose(); }}
                    style={{ ...pinnedBtn(compact), flex: "1 1 140px", background: "var(--lk-accent-160, rgba(201,146,42,0.16))", border: `1.5px solid ${AMBER}`, color: CREAM, justifyContent: "center" }}
                  >
                    <span style={{ fontSize: 17, fontWeight: 800 }}>{c.name}</span>
                  </button>
                ))}
                <button type="button" onClick={() => setChoosing(false)} style={{ ...pinnedBtn(compact), flex: "0 0 auto", background: "transparent", border: "1px solid var(--lk-line-250, rgba(255,255,255,0.25))", color: CREAM, justifyContent: "center" }}>
                  <span style={{ fontSize: 15, fontWeight: 700 }}>Cancel</span>
                </button>
              </div>
            ) : (
              <div style={{ display: "flex", gap: 10 }}>
                {canSwitch && (
                  <button
                    type="button"
                    data-testid="menu-switch"
                    onClick={() => {
                      if (switchTargets.length === 1) { onSwitchTo?.(switchTargets[0].id); onClose(); }
                      else setChoosing(true);
                    }}
                    style={{ ...pinnedBtn(compact), flex: "1.45 1 0", background: "var(--lk-accent-160, rgba(201,146,42,0.16))", border: `1.5px solid ${AMBER}`, color: CREAM }}
                  >
                    <Users size={20} strokeWidth={2.4} aria-hidden style={{ flexShrink: 0, color: AMBER_T }} />
                    <span style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
                      <span style={{ fontSize: 16, fontWeight: 800, lineHeight: 1.2 }}>{switchTargets.length === 1 ? `Switch to ${switchTargets[0].name}` : "Switch Grandchild"}</span>
                      <span style={{ fontSize: 12, fontWeight: 600, opacity: 0.8 }}>The call keeps going</span>
                    </span>
                  </button>
                )}
                {onEndCall && (
                  <button
                    type="button"
                    data-testid="menu-end-call"
                    onClick={() => { onEndCall(); onClose(); }}
                    style={{
                      ...pinnedBtn(compact), flex: "1 1 0",
                      background: "linear-gradient(135deg, #ef4444 0%, #dc2626 100%)",
                      border: "none", color: "#fff",
                      boxShadow: "0 8px 22px rgba(239,68,68,0.35)",
                    }}
                  >
                    {canSwitch ? (
                      <PhoneOff size={20} strokeWidth={2.4} aria-hidden style={{ flexShrink: 0 }} />
                    ) : (
                      <span aria-hidden style={{
                        width: 40, height: 40, borderRadius: 12, flexShrink: 0,
                        background: "var(--lk-fill-180, rgba(255,255,255,0.18))",
                        display: "inline-flex", alignItems: "center", justifyContent: "center",
                      }}>
                        <PhoneOff size={20} strokeWidth={2.4} />
                      </span>
                    )}
                    <span style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
                      <span style={{ fontSize: canSwitch ? 16 : 18, fontWeight: 800, lineHeight: 1.2 }}>End Visit</span>
                      {!canSwitch && <span style={{ fontSize: 13, fontWeight: 600, opacity: 0.9 }}>Ends the call and shows your visit summary.</span>}
                    </span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </>
  );
}

/** The pinned visit buttons' shared shape. */
function pinnedBtn(compact: boolean): React.CSSProperties {
  return {
    minHeight: compact ? 58 : 64,
    display: "flex", alignItems: "center", gap: 10,
    padding: "10px 14px", borderRadius: 16,
    fontFamily: FONT, textAlign: "left", cursor: "pointer",
    touchAction: "manipulation",
  };
}

function MenuRow({ entry, onActivate, compact = false }: { entry: MenuItem; onActivate: () => void; compact?: boolean }) {
  return (
    <button
      type="button"
      className="nm-menu-row"
      data-menu-key={entry.key}
      onClick={onActivate}
      style={{
        display: "flex", alignItems: "center", gap: 14,
        padding: compact ? "6px 12px" : "10px 12px", minHeight: compact ? 52 : 58,
        borderRadius: 14,
        backgroundColor: entry.active ? "var(--lk-accent-140, rgba(201,146,42,0.14))" : "transparent",
        border: `1px solid ${entry.active ? "var(--lk-accent-450, rgba(201,146,42,0.45))" : "transparent"}`,
        color: entry.destructive ? "var(--lk-bad-t2, #f87171)" : (entry.active ? AMBER_T : CREAM),
        fontFamily: FONT, textAlign: "left", cursor: "pointer",
        touchAction: "manipulation",
        transition: "background-color 140ms ease, transform 100ms ease",
      }}
    >
      <span aria-hidden style={{
        width: 36, height: 36, borderRadius: 10, flexShrink: 0,
        backgroundColor: entry.active ? "var(--lk-accent-200, rgba(201,146,42,0.2))" : "var(--lk-fill-070, rgba(255,255,255,0.07))",
        display: "inline-flex", alignItems: "center", justifyContent: "center",
      }}>
        {entry.icon}
      </span>
      <span style={{ display: "flex", flexDirection: "column", gap: compact ? 1 : 2, minWidth: 0, flex: 1 }}>
        <span style={{ fontSize: 17, fontWeight: 700, lineHeight: compact ? 1.2 : undefined }}>{entry.label}</span>
        {entry.sublabel && (
          <span style={{ fontSize: 13, fontWeight: 500, opacity: 0.65, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", lineHeight: compact ? 1.25 : undefined }}>{entry.sublabel}</span>
        )}
      </span>
      {entry.panel && <ChevronRight size={20} strokeWidth={2.2} aria-hidden style={{ opacity: 0.6, flexShrink: 0 }} />}
    </button>
  );
}

/* ── Panel building blocks ─────────────────────────────────────────── */

export function PanelSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <span style={{ color: "var(--lk-ink-700, rgba(247,240,227,0.7))", fontFamily: FONT, fontSize: 14, fontWeight: 800 }}>{title}</span>
      {children}
    </div>
  );
}

/** Big segmented control: one tap picks, the choice is obvious. */
export function Segmented<T extends string | number>({
  value, options, onChange, testId,
}: {
  value: T;
  options: Array<{ value: T; label: ReactNode; sub?: string }>;
  onChange: (v: T) => void;
  testId?: string;
}) {
  return (
    <div role="radiogroup" data-testid={testId} style={{ display: "flex", gap: 6, background: "var(--lk-fill-050, rgba(255,255,255,0.05))", padding: 4, borderRadius: 14, border: "1px solid var(--lk-line-100, rgba(255,255,255,0.1))" }}>
      {options.map(o => {
        const on = o.value === value;
        return (
          <button
            key={String(o.value)}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(o.value)}
            style={{
              flex: 1, minHeight: 50, borderRadius: 11, border: "none",
              background: on ? AMBER : "transparent",
              color: on ? NAVY : CREAM,
              fontFamily: FONT, fontSize: 15, fontWeight: 800,
              cursor: "pointer", touchAction: "manipulation",
              display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 1,
              transition: "background-color 140ms ease",
            }}
          >
            <span>{o.label}</span>
            {o.sub && <span style={{ fontSize: 11, fontWeight: 600, opacity: 0.75 }}>{o.sub}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** Full-width switch row (mic, camera, help tips). */
export function ToggleRow({ label, sub, on, onChange, icon, disabled, testId }: {
  label: string; sub?: string; on: boolean; onChange: (v: boolean) => void; icon?: ReactNode; disabled?: boolean; testId?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      data-testid={testId}
      disabled={disabled}
      onClick={() => onChange(!on)}
      style={{
        display: "flex", alignItems: "center", gap: 12, width: "100%",
        minHeight: 60, padding: "10px 14px", borderRadius: 14,
        background: "var(--lk-fill-050, rgba(255,255,255,0.05))", border: "1px solid var(--lk-line-100, rgba(255,255,255,0.1))",
        color: CREAM, fontFamily: FONT, textAlign: "left",
        cursor: disabled ? "not-allowed" : "pointer", opacity: disabled ? 0.45 : 1,
        touchAction: "manipulation",
      }}
    >
      {icon && <span aria-hidden style={{ display: "inline-flex", width: 28, justifyContent: "center" }}>{icon}</span>}
      <span style={{ flex: 1, display: "flex", flexDirection: "column", gap: 2 }}>
        <span style={{ fontSize: 17, fontWeight: 700 }}>{label}</span>
        {sub && <span style={{ fontSize: 13, opacity: 0.65 }}>{sub}</span>}
      </span>
      <span aria-hidden style={{
        width: 54, height: 32, borderRadius: 999, flexShrink: 0, position: "relative",
        background: on ? "#22c55e" : "var(--lk-fill-180, rgba(255,255,255,0.18))",
        transition: "background-color 160ms ease",
      }}>
        <span style={{
          position: "absolute", top: 3, left: on ? 25 : 3, width: 26, height: 26, borderRadius: "50%",
          background: "#fff", boxShadow: "0 2px 6px var(--lk-shadow-350, rgba(0,0,0,0.35))", transition: "left 160ms ease",
        }} />
      </span>
    </button>
  );
}

/** Plain action row inside a panel. */
export function PanelAction({ label, sub, icon, onClick, active, testId }: {
  label: string; sub?: string; icon?: ReactNode; onClick: () => void; active?: boolean; testId?: string;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      style={{
        display: "flex", alignItems: "center", gap: 12, width: "100%",
        minHeight: 56, padding: "10px 14px", borderRadius: 14,
        background: active ? "var(--lk-accent-160, rgba(201,146,42,0.16))" : "var(--lk-fill-050, rgba(255,255,255,0.05))",
        border: `1px solid ${active ? "var(--lk-accent-550, rgba(201,146,42,0.55))" : "var(--lk-line-100, rgba(255,255,255,0.1))"}`,
        color: active ? AMBER_T : CREAM, fontFamily: FONT, textAlign: "left",
        cursor: "pointer", touchAction: "manipulation",
      }}
    >
      {icon && <span aria-hidden style={{ display: "inline-flex", width: 28, justifyContent: "center", flexShrink: 0 }}>{icon}</span>}
      <span style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
        <span style={{ fontSize: 16, fontWeight: 700, overflow: "hidden", textOverflow: "ellipsis" }}>{label}</span>
        {sub && <span style={{ fontSize: 13, opacity: 0.65 }}>{sub}</span>}
      </span>
    </button>
  );
}

/* ── The panels ────────────────────────────────────────────────────── */

export function ReadingSetupPanel({
  pageMode, onPageModeChange,
  fontScale, onFontScaleChange,
  theme, onThemeChange,
  pointerMode, onPointerModeChange,
  quick = false,
}: {
  pageMode: "single" | "double"; onPageModeChange?: (m: "single" | "double") => void;
  fontScale: number; onFontScaleChange?: (s: number) => void;
  theme: ReadingTheme; onThemeChange?: (t: ReadingTheme) => void;
  pointerMode: PointerMode; onPointerModeChange?: (m: PointerMode) => void;
  /** Build 44 quick panel by the reading controls: page light first, no
   *  pointer explanation (the Menu's Reading Setup keeps both). */
  quick?: boolean;
}) {
  const sizeKey = fontScale >= 1.5 ? 1.5 : fontScale >= 1.25 ? 1.25 : fontScale >= 1 ? 1 : 0.85;
  const light = onThemeChange && (
        <PanelSection title="Light / Dark">
          <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 8 }} role="radiogroup" data-testid="setup-theme">
            {(["day", "bright", "sepia", "night"] as ReadingTheme[]).map(t => {
              const on = t === theme;
              const c = READING_THEMES[t];
              return (
                <button
                  key={t}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => onThemeChange(t)}
                  style={{
                    minHeight: 64, borderRadius: 12,
                    background: c.page, color: c.text,
                    border: on ? `3px solid ${AMBER}` : "1px solid var(--lk-line-250, rgba(255,255,255,0.25))",
                    fontFamily: FONT, fontSize: 13, fontWeight: 800,
                    cursor: "pointer", touchAction: "manipulation",
                    display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 2,
                  }}
                >
                  <span style={{ fontFamily: "Playfair Display, serif", fontSize: 18 }}>Aa</span>
                  {READING_THEME_LABEL[t]}
                </button>
              );
            })}
          </div>
        </PanelSection>
  );
  return (
    <>
      {quick && light}
      {onPageModeChange && (
        <PanelSection title="Pages">
          <Segmented
            testId="setup-pages"
            value={pageMode}
            onChange={onPageModeChange}
            options={[{ value: "single", label: "One page" }, { value: "double", label: "Two pages" }]}
          />
        </PanelSection>
      )}
      {onFontScaleChange && (
        <PanelSection title="Text size (both iPads)">
          <Segmented
            testId="setup-size"
            value={sizeKey}
            onChange={onFontScaleChange}
            options={[
              { value: 0.85, label: <span style={{ fontSize: 14 }}>A</span>, sub: "Small" },
              { value: 1, label: <span style={{ fontSize: 17 }}>A</span>, sub: "Medium" },
              { value: 1.25, label: <span style={{ fontSize: 20 }}>A</span>, sub: "Large" },
              { value: 1.5, label: <span style={{ fontSize: 23 }}>A</span>, sub: "Extra" },
            ]}
          />
        </PanelSection>
      )}
      {!quick && light}
      {onPointerModeChange && (
        <PanelSection title="Reading pointer">
          <Segmented
            testId="setup-pointer"
            value={pointerMode}
            onChange={onPointerModeChange}
            options={[
              { value: "finger", label: "👆 Finger" },
              { value: "ruler", label: "▬ Line" },
              { value: "off", label: "Off" },
            ]}
          />
          {!quick && (
            <span style={{ color: "var(--lk-ink-600, rgba(247,240,227,0.6))", fontFamily: FONT, fontSize: 13, lineHeight: 1.4 }}>
              Slide your finger slowly along the words; the child sees it move. A quick flick still turns the page.
            </span>
          )}
        </PanelSection>
      )}
    </>
  );
}

export function CameraMicPanel() {
  const { isMicEnabled, isCameraEnabled, setMicEnabled, setCameraEnabled, status, canFlipCamera, flipCamera, isCameraFlipped } = useVideoSession();
  const live = status !== "idle" && status !== "error";
  return (
    <>
      <ToggleRow testId="cam-mic" label="Microphone" sub={isMicEnabled ? "They can hear you" : "Muted"} on={isMicEnabled} onChange={setMicEnabled} disabled={!live} icon={<span style={{ fontSize: 20 }}>🎤</span>} />
      <ToggleRow testId="cam-cam" label="Camera" sub={isCameraEnabled ? "They can see you" : "Camera off"} on={isCameraEnabled} onChange={setCameraEnabled} disabled={!live} icon={<span style={{ fontSize: 20 }}>📷</span>} />
      {canFlipCamera && (
        <PanelAction
          testId="cam-flip"
          label={isCameraFlipped ? "Switch back to the front camera" : "Flip camera"}
          sub={isCameraFlipped ? "Showing the back camera" : "Use the back camera to show something"}
          icon={<span style={{ fontSize: 20 }}>🔄</span>}
          onClick={flipCamera}
        />
      )}
      {!live && (
        <span style={{ color: "var(--lk-ink-600, rgba(247,240,227,0.6))", fontFamily: FONT, fontSize: 14 }}>
          Video isn't connected right now.
        </span>
      )}
    </>
  );
}

/** Help tips on/off, shared with the old corner "Need help?" pill. */
export function readHelpTipsOn(): boolean {
  try { return localStorage.getItem("nevermiss_phase_cards") !== "off"; } catch { return true; }
}
export function setHelpTipsOn(val: boolean) {
  try { localStorage.setItem("nevermiss_phase_cards", val ? "on" : "off"); } catch {}
  window.dispatchEvent(new StorageEvent("storage", { key: "nevermiss_phase_cards", newValue: val ? "on" : "off" }));
  if (val) window.dispatchEvent(new CustomEvent("nm:help-reactivated"));
}

export function HelpFeedbackPanel({ onSendFeedback, close }: { onSendFeedback?: () => void; close: () => void }) {
  const [tips, setTips] = useState(readHelpTipsOn);
  const lcp = useProtectedBooks();
  const [toggled, setToggled] = useState(false);
  const taps = useRef<number[]>([]);
  const tapAbout = () => {
    const now = Date.now();
    taps.current = [...taps.current.filter(t => now - t < 4000), now];
    if (taps.current.length < 7) return;
    taps.current = [];
    setLcpTestOn(!lcp.on);
    setToggled(true);
  };
  return (
    <>
      {onSendFeedback && (
        <PanelAction
          testId="help-feedback"
          label="Send Feedback"
          sub="Tell us what's working and what isn't"
          icon={<span style={{ fontSize: 20 }}>✉️</span>}
          onClick={() => { close(); onSendFeedback(); }}
        />
      )}
      <ToggleRow
        testId="help-tips"
        label="Help tips"
        sub={tips ? "Short tips appear on each new screen" : "Tips are hidden"}
        on={tips}
        onChange={(v) => { setTips(v); setHelpTipsOn(v); }}
        icon={<span style={{ fontSize: 20 }}>💡</span>}
      />
      {lcp.on && (
        <PanelAction
          testId="help-protected-books"
          label="Protected books (test)"
          sub="Add and unlock LCP licence files on this iPad"
          icon={<span style={{ fontSize: 20 }}>🔒</span>}
          onClick={() => { close(); openProtectedBooksSheet(); }}
        />
      )}
      {/* Build 53: 7 quick taps here switch the hidden test tools on or off. */}
      <button
        type="button"
        data-testid="help-about"
        onClick={tapAbout}
        style={{ alignSelf: "center", minHeight: 44, padding: "8px 16px", background: "none", border: "none", color: "var(--lk-ink-500, rgba(247,240,227,0.5))", fontFamily: FONT, fontSize: 13, cursor: "default", touchAction: "manipulation", WebkitTapHighlightColor: "transparent" }}
      >
        NeverMiss · {APP_BUILD}{toggled ? ` · test tools ${lcp.on ? "on" : "off"}` : ""}
      </button>
    </>
  );
}

export function ChaptersPanel({
  chapters, currentIndex, pageNum, pageTotal, onJump, close,
}: {
  chapters: Array<{ title: string; page: number }>;
  currentIndex: number;
  pageNum: number;
  pageTotal: number;
  onJump: (page: number) => void;
  close: () => void;
}) {
  return (
    <>
      <div style={{ color: CREAM, fontFamily: FONT, fontSize: 16, fontWeight: 700, padding: "0 4px" }}>
        Page {pageNum} of {pageTotal}
      </div>
      {chapters.length > 1 ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }} data-testid="chapter-list">
          {chapters.map((c, i) => (
            <PanelAction
              key={`${c.page}-${i}`}
              label={c.title}
              sub={i === currentIndex ? "You are here" : undefined}
              active={i === currentIndex}
              icon={<span style={{ fontFamily: FONT, fontSize: 14, fontWeight: 800, opacity: 0.8 }}>{i + 1}</span>}
              onClick={() => { onJump(c.page); close(); }}
            />
          ))}
        </div>
      ) : (
        <PanelAction
          label="Back to the beginning"
          icon={<span style={{ fontSize: 18 }}>⏮</span>}
          onClick={() => { onJump(1); close(); }}
        />
      )}
    </>
  );
}

/** A plain page slider for long books (Rick's Build 39 G3). Since Rick's
 *  Dec 10 note it sits in the main Menu right under Chapters & Pages,
 *  not inside that panel. The page number follows the thumb; the book
 *  moves when the finger lifts. */
export function PageSlider({ pageNum, pageTotal, onGo }: { pageNum: number; pageTotal: number; onGo: (n: number) => void }) {
  const [value, setValue] = useState(pageNum);
  const dragging = useRef(false);
  const compact = useShortScreen();
  useEffect(() => { if (!dragging.current) setValue(pageNum); }, [pageNum]);
  const commit = () => {
    if (!dragging.current) return;
    dragging.current = false;
    if (value !== pageNum) onGo(value);
  };
  const pct = pageTotal > 1 ? ((value - 1) / (pageTotal - 1)) * 100 : 0;
  return (
    <div data-testid="page-slider" style={{
      margin: compact ? "0 0 2px" : "0 0 4px",
      padding: compact ? "7px 16px 2px" : "10px 16px 4px",
      borderRadius: 14,
      background: "var(--lk-fill-060, rgba(255,255,255,0.06))",
      border: "1px solid var(--lk-line-100, rgba(255,255,255,0.10))",
    }}>
      <style>{`
        .nm-page-slider { -webkit-appearance: none; appearance: none; width: 100%; height: 40px; background: transparent; margin: 0; touch-action: none; }
        .nm-page-slider::-webkit-slider-runnable-track { height: 8px; border-radius: 999px; background: linear-gradient(90deg, ${AMBER} 0%, ${AMBER} var(--nm-pct), var(--lk-glass-180, rgba(255,255,255,0.18)) var(--nm-pct)); }
        .nm-page-slider::-webkit-slider-thumb { -webkit-appearance: none; width: 34px; height: 34px; margin-top: -13px; border-radius: 50%; background: ${AMBER}; border: 3px solid ${CREAM}; box-shadow: 0 3px 10px var(--lk-shadow-450, rgba(0,0,0,0.45)); }
        .nm-page-slider::-moz-range-track { height: 8px; border-radius: 999px; background: var(--lk-fill-180, rgba(255,255,255,0.18)); }
        .nm-page-slider::-moz-range-thumb { width: 30px; height: 30px; border-radius: 50%; background: ${AMBER}; border: 3px solid ${CREAM}; }
      `}</style>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", fontFamily: FONT, color: CREAM, marginBottom: 2 }}>
        <span style={{ fontSize: 15, fontWeight: 700 }}>Go to page</span>
        <span data-testid="page-slider-value" style={{ fontSize: 18, fontWeight: 800 }}>{value} <span style={{ fontSize: 13, fontWeight: 600, opacity: 0.7 }}>of {pageTotal}</span></span>
      </div>
      <input
        type="range"
        className="nm-page-slider"
        aria-label="Go to page"
        min={1}
        max={pageTotal}
        step={1}
        value={value}
        style={{ ["--nm-pct" as string]: `${pct}%` } as React.CSSProperties}
        onPointerDown={() => { dragging.current = true; }}
        onChange={(e) => { dragging.current = true; setValue(Number((e.target as HTMLInputElement).value)); }}
        onPointerUp={commit}
        onTouchEnd={commit}
        onKeyUp={commit}
        onBlur={commit}
      />
    </div>
  );
}

/** "End your visit?" confirm (Master Plan §4): Cancel / End Visit. */
export function EndCallConfirm({
  onCancel, onConfirm,
  title = "End this visit?",
  body = "The call ends on both iPads and you'll see your visit summary. Your place in the book is saved.",
  confirmLabel = "End Visit",
  cancelLabel = "Cancel",
  testId = "end-call-confirm",
}: {
  onCancel: () => void; onConfirm: () => void;
  /** The same question for Home during a visit and for Sign Out. */
  title?: string; body?: string; confirmLabel?: string; cancelLabel?: string; testId?: string;
}) {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="end-call-title"
      data-testid={testId}
      style={{
        position: "absolute", inset: 0, zIndex: 80,
        backgroundColor: "var(--lk-deep-780, rgba(8,15,30,0.78))",
        display: "flex", alignItems: "center", justifyContent: "center",
        padding: 20,
        animation: "phase-intro-fade 0.2s ease-out",
      }}
    >
      <div style={{
        backgroundColor: "var(--lk-n-162240, #162240)",
        border: "1px solid rgba(248,113,113,0.45)",
        borderRadius: 22,
        padding: "26px 24px 22px",
        width: "100%", maxWidth: 420,
        textAlign: "center",
        boxShadow: "0 18px 60px var(--lk-shadow-550, rgba(0,0,0,0.55))",
        animation: "phase-card-up 0.28s cubic-bezier(0.22,1,0.36,1)",
      }}>
        <div id="end-call-title" style={{ color: CREAM, fontFamily: "Playfair Display, serif", fontSize: 28, fontWeight: 700 }}>
          {title}
        </div>
        <div style={{ color: "var(--lk-ink-780, rgba(247,240,227,0.78))", fontFamily: FONT, fontSize: 17, lineHeight: 1.5, marginTop: 8, marginBottom: 22 }}>
          {body}
        </div>
        <div style={{ display: "flex", gap: 12 }}>
          <button
            type="button"
            onClick={onCancel}
            style={{
              flex: 1, minHeight: 58, backgroundColor: "var(--lk-fill-070, rgba(255,255,255,0.07))", color: CREAM,
              border: "1px solid var(--lk-line-200, rgba(255,255,255,0.2))", borderRadius: 999,
              fontFamily: FONT, fontWeight: 800, fontSize: 18, cursor: "pointer", touchAction: "manipulation",
            }}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            style={{
              flex: 1, minHeight: 58, backgroundColor: "#ef4444", color: "white",
              border: "none", borderRadius: 999,
              fontFamily: FONT, fontWeight: 800, fontSize: 18, cursor: "pointer", touchAction: "manipulation",
              boxShadow: "0 6px 22px rgba(239,68,68,0.35)",
            }}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
