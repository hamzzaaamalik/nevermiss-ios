import { useEffect, useRef, useState } from "react";
import { CHARACTERS, characterBg, type CharacterId } from "./characterBus";

/**
 * "Be a character" in Silly Faces (Build 45): Me plus every character, in
 * one row that scrolls sideways. Each button shows the character's face
 * and its name (a picture alone fails the grandparent test).
 */
const BASE = (import.meta.env.BASE_URL || "/").replace(/\/?$/, "/");

function Face({ id, emoji }: { id: CharacterId; emoji: string }) {
  const [broken, setBroken] = useState(false);
  const bg = characterBg(id);
  return (
    <span aria-hidden style={{
      width: 38, height: 38, borderRadius: "50%", flexShrink: 0, overflow: "hidden",
      background: `radial-gradient(circle at 50% 35%, ${bg[0]}, ${bg[1]})`,
      display: "inline-flex", alignItems: "center", justifyContent: "center",
    }}>
      {broken
        ? <span style={{ fontSize: 22, lineHeight: 1 }}>{emoji}</span>
        : <img src={`${BASE}characters/${id}.png`} alt="" draggable={false} onError={() => setBroken(true)} style={{ width: 38, height: 38, display: "block" }} />}
    </span>
  );
}

export function CharacterPicker({ value, onChange }: { value: CharacterId | null; onChange: (id: CharacterId | null) => void }) {
  const rowRef = useRef<HTMLDivElement | null>(null);
  // Keep the chosen one in view.
  useEffect(() => {
    const el = rowRef.current?.querySelector<HTMLElement>('[aria-checked="true"]');
    el?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
  }, [value]);
  const fade = "linear-gradient(to right, transparent 0, #000 14px, #000 calc(100% - 22px), transparent 100%)";
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, width: "100%" }}>
      <span style={{ color: "var(--lk-glass-400, rgba(255,255,255,0.4))", fontFamily: "DM Sans, sans-serif", fontSize: "9px", fontWeight: 700, letterSpacing: "0.12em", flexShrink: 0, lineHeight: 1.2, textAlign: "center" }}>🎭 BE A<br />CHARACTER</span>
      <div
        ref={rowRef}
        role="radiogroup"
        aria-label="Be a character"
        data-testid="character-picker"
        style={{
          display: "flex", gap: 8, overflowX: "auto", overflowY: "hidden", flex: 1, minWidth: 0,
          padding: "2px 18px 2px 8px", scrollbarWidth: "none", WebkitOverflowScrolling: "touch",
          maskImage: fade, WebkitMaskImage: fade, touchAction: "pan-x",
        }}
      >
        {([{ id: null, label: "Me", emoji: "📷" }, ...CHARACTERS] as Array<{ id: CharacterId | null; label: string; emoji: string }>).map(ch => {
          const on = value === ch.id;
          return (
            <button
              key={ch.label}
              type="button"
              role="radio"
              aria-checked={on}
              data-testid={`character-${ch.id ?? "me"}`}
              onClick={() => onChange(ch.id)}
              style={{
                minHeight: 46, padding: "0 14px 0 4px", borderRadius: 999, cursor: "pointer", touchAction: "manipulation", flexShrink: 0,
                background: on ? "rgba(192,132,252,0.35)" : "var(--lk-fill-080, rgba(255,255,255,0.08))",
                border: `1.5px solid ${on ? "#c084fc" : "var(--lk-line-250, rgba(255,255,255,0.25))"}`,
                color: on ? "var(--lk-purple-t, #c084fc)" : "var(--lk-ink-850, rgba(247,240,227,0.85))",
                fontFamily: "DM Sans, sans-serif", fontSize: 14, fontWeight: 800, whiteSpace: "nowrap",
                display: "inline-flex", alignItems: "center", gap: 7,
              }}
            >
              {ch.id
                ? <Face id={ch.id} emoji={ch.emoji} />
                : <span aria-hidden style={{ width: 38, height: 38, borderRadius: "50%", background: "rgba(255,255,255,0.12)", display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: 20 }}>{ch.emoji}</span>}
              {ch.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
