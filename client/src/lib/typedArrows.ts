/**
 * Typed arrows in some words (#986): `->`, `-->`, `<-`, `<--`, `<->` and
 * their kin, a `<` or `>` joined to one to three hyphens.
 *
 * Geist Sans and Inter join these into one arrow (a ligature), Geist's wider
 * than the characters typed and Inter's narrower. WebKit, the engine of the
 * app on Linux, Mac and iPhone, measures words in the pieces a line may break
 * between, and a hyphen ends a piece, so it measured `-->` as three narrow
 * marks and then drew one wide arrow over the space after it. Whatever came
 * next in another box (a link, a mention, bold words) sat against the arrow.
 * An arrow given a box of its own that no line may break inside is measured
 * as it is drawn (`.nx-text-arrow`, `MessageText.css`).
 *
 * The characters stay as typed: this only says where the arrows are. An arrow
 * is at most five characters, so a long run of hyphens (a divider) keeps all
 * but its last three in the words, where a line may still break.
 */
const ARROW = /<-{1,3}>?|-{1,3}>/g;

/** A piece of some words: an arrow, or the words between arrows. */
export interface ArrowPart {
  text: string;
  arrow: boolean;
}

/** Some words in order, split around their arrows. Joined, they are the words again. */
export function arrowParts(text: string): ArrowPart[] {
  const parts: ArrowPart[] = [];
  let from = 0;
  for (const found of text.matchAll(ARROW)) {
    const at = found.index;
    if (at > from) parts.push({ text: text.slice(from, at), arrow: false });
    parts.push({ text: found[0], arrow: true });
    from = at + found[0].length;
  }
  if (from < text.length || parts.length === 0) parts.push({ text: text.slice(from), arrow: false });
  return parts;
}
