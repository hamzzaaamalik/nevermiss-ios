/**
 * How big a character is drawn over a person's face, and where.
 *
 * Rick's Build 51 review: the characters were too large; they should be
 * close to the sunglasses smiley, which covers the face and lets some hair
 * show. Sizes are shares of the face's height (forehead to chin).
 */
/** The character's head, without ears or horns: at least this tall and this wide. */
const COVER_TALL = 1.2;
const COVER_WIDE = 1.14;
/** Centre of the character below the middle of the head, so the chin stays covered. */
const DROP = 0.07;
/** A mane covers hair and chin by itself, so the lion can be smaller; the alien has a narrow chin. */
const TRIM: Record<string, number> = { lion: 0.84, alien: 1.06 };

/** A character's head on its canvas (Stage.headAnchor): middle and half sizes, as shares of the canvas. */
interface Anchor { x: number; y: number; rx: number; ry: number }

/** Where to draw a square canvas of `side` pixels so the character sits on a head at `x`, `y` with face height `size`. */
export function placeCharacter(a: Anchor, id: string | null, side: number, head: { x: number; y: number; size: number }): { left: number; top: number; scale: number } {
  const trim = (id && TRIM[id]) || 1;
  const scale = Math.max(COVER_TALL / (2 * a.ry), COVER_WIDE / (2 * a.rx)) * (head.size / side) * trim;
  return { left: head.x - scale * a.x * side, top: head.y + DROP * head.size - scale * a.y * side, scale };
}
