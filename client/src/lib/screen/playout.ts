/**
 * When a watched screen's pictures are drawn (SPEC §4.20, #1029): at the
 * pace they were captured, a little behind, not the moment each is decoded.
 * A line that delivers in bursts (wifi, a busy home line) brings three or
 * four frames at once and then nothing for a while. Drawn as they landed,
 * all but the last of each burst were replaced before the screen showed
 * them, and the picture moved in 50 ms jerks (#1028). Held here and drawn by
 * the time stamp each frame carries, they come out evenly.
 *
 * How far behind is the caller's `behindMs`: the same as the share's sound
 * waits, so the picture and its sound still line up.
 *
 * The sharer's clock isn't this computer's, so the time stamps are put onto
 * this one by the frame that came quickest after it was captured, over the
 * last few seconds: that one is the line at its fastest. Every picture is
 * due `behindMs` after the quickest would have come, so whatever its stamp
 * says, no picture waits more than `behindMs` after its frame came. A few
 * seconds, not the whole share, so two computers' clocks running at slightly
 * different speeds can't add up to a picture that's always late.
 *
 * Generic in the picture, so the tests can drive it without a decoder.
 */

/** How long the quickest frame counts: one window and the one before it. */
const WINDOW_MS = 5_000;
/** A stamp this far before the newest is another clock, not a late frame. */
const NEW_CLOCK_MS = 1_000;
/** The most pictures held, for a page that isn't drawing: twice what 80 ms holds at 60 fps. */
export const MOST_HELD = 12;
/** One screen refresh at 60 Hz: a picture whose next is due this long ago or more is skipped. */
const REFRESH_MS = 1_000 / 60;

interface Held<P> {
  picture: P;
  /** When it was captured, in milliseconds on the sharer's clock. */
  stamp: number;
}

export class Playout<P> {
  #held: Held<P>[] = [];
  /** How long the quickest frame took to come in this window, and in the one before, in milliseconds. */
  #quickest: number | null = null;
  #quickestBefore: number | null = null;
  #windowFrom = Number.NEGATIVE_INFINITY;
  /** The newest stamp that came, and the newest held or drawn. */
  #newestCame: number | null = null;
  #newestHeld: number | null = null;

  constructor(
    /** How far behind the quickest frame pictures are drawn, in milliseconds. */
    readonly behindMs: number,
    /** A picture that won't be drawn: `skipped` when it was never shown, not one already shown made again. */
    readonly letGo: (picture: P, skipped: boolean) => void,
  ) {}

  /** A frame came off the socket at `at` (this page's clock), captured at `stamp` (the sharer's), both in milliseconds. */
  came(stamp: number, at: number): void {
    // A stamp well before the last is the sharer's clock starting again: the old quickest says nothing about it.
    if (this.#newestCame !== null && stamp < this.#newestCame - NEW_CLOCK_MS) this.#forgetClock();
    this.#newestCame = Math.max(this.#newestCame ?? stamp, stamp);
    if (at - this.#windowFrom >= WINDOW_MS) {
      this.#quickestBefore = at - this.#windowFrom >= 2 * WINDOW_MS ? null : this.#quickest;
      this.#quickest = null;
      this.#windowFrom = at;
    }
    const took = at - stamp;
    if (this.#quickest === null || took < this.#quickest) this.#quickest = took;
  }

  /** When a picture captured at `stamp` is due, on this page's clock: at once while nothing has come to tell. */
  due(stamp: number): number {
    const quickest = this.#quickest === null ? this.#quickestBefore : this.#quickestBefore === null ? this.#quickest : Math.min(this.#quickest, this.#quickestBefore);
    return quickest === null ? Number.NEGATIVE_INFINITY : stamp + quickest + this.behindMs;
  }

  /** A decoded picture, captured at `stamp`, at `now`: held until it's due. */
  add(picture: P, stamp: number, now: number): void {
    const newest = this.#newestHeld;
    if (newest !== null && stamp <= newest) {
      // A picture already held or drawn, made again as a key frame for
      // somebody who started watching: it's decoded, as what follows
      // builds on it, and not shown twice.
      if (newest - stamp < NEW_CLOCK_MS) {
        this.letGo(picture, false);
        return;
      }
      // The sharer's clock started again: what's held was on the old one.
      this.#letAllGo(true);
    }
    this.#newestHeld = stamp;
    this.#held.push({ picture, stamp });
    this.#catchUp(now);
    // Nothing drawing (a page out of sight draws nothing): the oldest go.
    while (this.#held.length > MOST_HELD) this.#skip();
  }

  /** At a screen refresh at `at`: the picture to draw now, or null to leave the last one up. */
  next(at: number): P | null {
    this.#catchUp(at);
    const first = this.#held[0];
    if (!first || this.due(first.stamp) > at) return null;
    this.#held.shift();
    return first.picture;
  }

  /** How many pictures are held. */
  get size(): number {
    return this.#held.length;
  }

  /** Let go of everything held and forget the clock: another share, or this one started again. */
  clear(): void {
    this.#letAllGo(false);
    this.#forgetClock();
    this.#newestHeld = null;
  }

  /**
   * Drawn one a refresh, oldest first, the screen would stay behind after
   * the line held frames back: a picture whose next is due a refresh ago or
   * longer is skipped, so it catches up at once.
   */
  #catchUp(at: number): void {
    while (this.#held.length >= 2 && this.due(this.#held[1]?.stamp ?? Number.POSITIVE_INFINITY) <= at - REFRESH_MS) this.#skip();
  }

  #skip(): void {
    const held = this.#held.shift();
    if (held) this.letGo(held.picture, true);
  }

  #letAllGo(skipped: boolean): void {
    const held = this.#held;
    this.#held = [];
    for (const one of held) this.letGo(one.picture, skipped);
  }

  #forgetClock(): void {
    this.#quickest = null;
    this.#quickestBefore = null;
    this.#windowFrom = Number.NEGATIVE_INFINITY;
    this.#newestCame = null;
  }
}
