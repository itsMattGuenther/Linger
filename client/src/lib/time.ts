/**
 * Turning timestamps into what the stream shows: session labels, clock times,
 * and how faded a message body is.
 *
 * All of it is pure and takes `now` as an argument rather than reading the
 * clock, because "yesterday afternoon" is only correct relative to a moment and
 * that moment has to be testable.
 */

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** A group breaks when the same author goes quiet this long (SPEC §4.7). */
export const GROUP_BREAK_MS = 10 * MINUTE_MS;
/** A session breaks when the *room* goes quiet this long (SPEC §4.7). */
export const SESSION_BREAK_MS = 3 * HOUR_MS;

/** The furthest a `Date` reaches either side of 1970. */
const MAX_TIME_MS = 8.64e15;

/**
 * Whether a time can be drawn at all. Every time drawn comes from a server,
 * and one past what a `Date` can hold, or not a number, makes
 * `Intl.DateTimeFormat#format` and `Date#toISOString` throw `RangeError`.
 * Thrown while drawing, that blanked the whole list window (#509). A server
 * stamps its own times, so it takes a bug, a damaged database or a server
 * running different code; every formatter here draws such a time as no
 * time ("") rather than throwing.
 */
export function validTime(at: number): boolean {
  return typeof at === "number" && Math.abs(at) <= MAX_TIME_MS;
}

/** A `<time>`'s machine-readable `dateTime`, or none for a time that can't be drawn (#509). */
export function isoTime(at: number): string | undefined {
  return validTime(at) ? new Date(at).toISOString() : undefined;
}

/** The part of the day a timestamp falls in. */
type Part = "late night" | "morning" | "afternoon" | "evening" | "night";

function partOf(hour: number): Part {
  if (hour < 5) return "late night";
  if (hour < 12) return "morning";
  if (hour < 17) return "afternoon";
  if (hour < 21) return "evening";
  return "night";
}

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/**
 * Whole calendar days from `from` to `to`. Rounding is what makes this survive
 * daylight saving, where a "day" is 23 or 25 hours long.
 */
function daysBetween(from: Date, to: Date): number {
  return Math.round((startOfDay(to).getTime() - startOfDay(from).getTime()) / DAY_MS);
}

// One formatter per shape, built once. `toLocaleString(undefined, options)`
// builds a fresh `Intl.DateTimeFormat` on every call, and that is slow enough
// to matter here: every message row formats its time twice, and scrolling the
// stream re-renders rows on every frame. Before these were shared, formatting
// dates was a quarter of the work of a scroll (#170).
//
// Each is built the first time something formats with it, not when the file
// loads. The first formatter a page builds loads the engine's date and
// time-zone data, 12-55 ms in WebKitGTK, and every window loads this file,
// including ones that show no date at all (#535).
//
// `undefined` is still the machine's own locale and zone; they are read once,
// the first time each formatter is used, rather than on every call.

/**
 * A date formatter in the machine's own locale, built on first use and then
 * kept. The other modules that format dates use it too, so loading any of
 * them builds nothing (#535).
 */
export function dateFormat(options: Intl.DateTimeFormatOptions): () => Intl.DateTimeFormat {
  let built: Intl.DateTimeFormat | undefined;
  return () => (built ??= new Intl.DateTimeFormat(undefined, options));
}

const WEEKDAY = dateFormat({ weekday: "long" });
const MONTH_DAY = dateFormat({ month: "long", day: "numeric" });
const MONTH_DAY_YEAR = dateFormat({ month: "long", day: "numeric", year: "numeric" });
const CLOCK = dateFormat({ hour: "numeric", minute: "2-digit" });
const FULL = dateFormat({ dateStyle: "full", timeStyle: "short" });
const HIT = dateFormat({ dateStyle: "medium", timeStyle: "short" });

/**
 * The natural-language label on a session divider: `SATURDAY MORNING`,
 * `YESTERDAY AFTERNOON`, `LATE TUESDAY NIGHT` (SPEC §4.7 — the CSS uppercases
 * it, so this returns ordinary sentence-shaped text).
 *
 * Weekday and date are formatted in the machine's own locale, so they land in
 * whatever language and date order the machine is set to.
 */
export function sessionLabel(at: number, now: number): string {
  if (!validTime(at) || !validTime(now)) return "";
  const when = new Date(at);
  const part = partOf(when.getHours());

  // The small hours belong to the evening before: 2am Wednesday is "late
  // Tuesday night", which is how people say it. Building the previous day by
  // date rather than subtracting 24 hours keeps it right across a DST shift.
  const anchor =
    part === "late night"
      ? new Date(when.getFullYear(), when.getMonth(), when.getDate() - 1)
      : when;
  // The first moment a date can hold has no day before it (#509).
  if (!validTime(anchor.getTime())) return "";

  const today = new Date(now);
  const ago = daysBetween(anchor, today);
  const weekday = WEEKDAY().format(anchor);
  const dated =
    anchor.getFullYear() === today.getFullYear()
      ? MONTH_DAY().format(anchor)
      : MONTH_DAY_YEAR().format(anchor);

  // A message dated after today: a server whose clock ran ahead, or a reader's
  // that is behind. "This evening" was wrong for it, and "in 2 days" no way
  // to talk about a message (#512), so it's named by its date. A clock a few
  // minutes out never gets here: past midnight, the small hours still
  // belong to today's night.
  if (ago < 0) return `${part === "late night" ? `late ${weekday} night` : `${weekday} ${part}`}, ${dated}`;

  // Past a week the weekday alone stops locating anything, so the date joins it.
  const suffix = ago < 7 ? "" : `, ${dated}`;

  if (part === "late night") {
    if (ago === 1) return `late last night${suffix}`;
    return `late ${weekday} night${suffix}`;
  }
  if (part === "night") {
    if (ago === 0) return "tonight";
    if (ago === 1) return "last night";
    return `${weekday} night${suffix}`;
  }
  if (ago === 0) return `this ${part}`;
  if (ago === 1) return `yesterday ${part}`;
  return `${weekday} ${part}${suffix}`;
}

/** The local time on a message group header. */
export function clockTime(at: number): string {
  return validTime(at) ? CLOCK().format(at) : "";
}

/**
 * When something was set, the way the end of a sentence says it: "at 10:52
 * PM" today, "yesterday", "on Wednesday" this week, "on October 3" further
 * back, and the year once it isn't this one. For a room's message of the day
 * (#464): "set by Matt at 10:52 PM".
 */
export function setWhen(at: number, now: number): string {
  if (!validTime(at)) return "";
  const then = new Date(at);
  const today = new Date(now);
  const days = daysBetween(then, today);
  if (days <= 0) return `at ${CLOCK().format(at)}`;
  if (days === 1) return "yesterday";
  if (days < 7) return `on ${WEEKDAY().format(at)}`;
  return `on ${(then.getFullYear() === today.getFullYear() ? MONTH_DAY : MONTH_DAY_YEAR)().format(at)}`;
}

/**
 * When something last happened, as a row's short note says it: the time
 * today, "yesterday", the weekday this week, the date further back, and the
 * year once it isn't this one. For a board's posts (SPEC §4.21): "Sam,
 * Tuesday".
 */
export function dayWhen(at: number, now: number): string {
  if (!validTime(at)) return "";
  const then = new Date(at);
  const today = new Date(now);
  const days = daysBetween(then, today);
  if (days <= 0) return CLOCK().format(at);
  if (days === 1) return "yesterday";
  if (days < 7) return WEEKDAY().format(at);
  return (then.getFullYear() === today.getFullYear() ? MONTH_DAY : MONTH_DAY_YEAR)().format(at);
}

/**
 * When something will happen, the way the end of a sentence says it: "at
 * 8:52 PM" today, "tomorrow at 8:52 PM", "on Friday" this week, "on October
 * 24" further on, and the year once it isn't this one. For a poll closing
 * (#474): "Closes tomorrow at 8:52 PM."
 */
export function closesWhen(at: number, now: number): string {
  if (!validTime(at)) return "";
  const then = new Date(at);
  const today = new Date(now);
  const days = daysBetween(today, then);
  if (days <= 0) return `at ${CLOCK().format(at)}`;
  if (days === 1) return `tomorrow at ${CLOCK().format(at)}`;
  if (days < 7) return `on ${WEEKDAY().format(at)}`;
  return `on ${(then.getFullYear() === today.getFullYear() ? MONTH_DAY : MONTH_DAY_YEAR)().format(at)}`;
}

/** The full date and time, for the tooltip on a timestamp. */
export function fullTime(at: number): string {
  return validTime(at) ? FULL().format(at) : "";
}

/**
 * Date and time on one line, for a search hit (SPEC §4.12).
 *
 * Shorter than `fullTime`, which spells the weekday out and is a tooltip's
 * worth of words. A result line already carries a name, a room and a snippet;
 * the date has to fit beside them and still say which year.
 */
export function hitTime(at: number): string {
  return validTime(at) ? HIT().format(at) : "";
}

/**
 * How opaque a message body is, by age (SPEC §5.6). Scrolling up should feel
 * like walking into the past, and the floor is 78% — old is not unreadable.
 */
export function ageOpacity(at: number, now: number): number {
  const age = now - at;
  if (age < HOUR_MS) return 1;
  if (age < DAY_MS) return 0.88;
  return 0.78;
}
