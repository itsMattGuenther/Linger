/**
 * The Settings window's words and the small decisions behind its controls
 * (docs/design/buddy-list.md, "Settings"; docs/design/parity.md, SET). Pure,
 * so the copy's casing and vocabulary (lessons L-09, SPEC §1) and every rule
 * here are unit-tested without a window.
 *
 * Headings and navigation labels are in title case; sentences are in
 * sentence case (SPEC §5.6, #90).
 */
import type { NotifyRule } from "../../generated/NotifyRule";
import type { ServerHealth } from "../../generated/ServerHealth";
import type { Room } from "../../generated/Room";
import type { UserId } from "../../generated/UserId";
import { placeWords } from "../../lib/boards";
import { QUIET_STEP_MINUTES, type SoundCategory, type SoundCue } from "../../lib/sound";
import { setWhen } from "../../lib/time";

export type SettingsKey =
  | "profile"
  | "appearance"
  | "windows"
  | "sound"
  | "notifications"
  | "account"
  | "servers"
  | "rooms"
  | "invites"
  | "people"
  | "emoji"
  | "server";

/** What the window has to show, which decides which sections exist. */
export interface SettingsScope {
  /** The server you host, by name, or null: Hosting appears only for the host or a co-host (SRV-8, #424). */
  hosting: string | null;
  /** You co-host it rather than host it (#424). */
  cohost?: boolean;
  /** More than one server signed in: Servers appears only then. */
  severalServers: boolean;
  /** With several, the name of the one Settings shows (#719), for the words that say whose you it is. */
  server?: string;
  /** Something to choose in Windows (it appears only when there is). */
  windows: boolean;
  /** The phone app: Notifications are the phone's own (#830), and there's no Windows (SPEC §4.15). */
  phone?: boolean;
}

export type SettingsEntry =
  | { kind: "group"; label: string; sub?: string }
  | { kind: "item"; key: SettingsKey; label: string };

export const SECTION_LABELS: Record<SettingsKey, string> = {
  profile: "Profile",
  appearance: "Appearance",
  windows: "Windows",
  sound: "Sound & Voice",
  notifications: "Notifications",
  account: "Account & App",
  servers: "Servers",
  rooms: "Rooms",
  invites: "Invites",
  people: "People",
  emoji: "Emoji",
  server: "Server",
};

/** A section's name here: on the phone, which is text only for now, Sound has no Voice (SPEC §4.15). */
export function sectionLabel(key: SettingsKey, scope: SettingsScope): string {
  return key === "sound" && scope.phone === true ? "Sound" : SECTION_LABELS[key];
}

/** The sidebar, in order. Host sections sit under the server's name; a member never sees them. */
export function settingsEntries(scope: SettingsScope): SettingsEntry[] {
  const item = (key: SettingsKey): SettingsEntry => ({ kind: "item", key, label: sectionLabel(key, scope) });
  return [
    { kind: "group", label: "You" },
    item("profile"),
    { kind: "group", label: "This App" },
    item("appearance"),
    ...(scope.windows && scope.phone !== true ? [item("windows")] : []),
    item("sound"),
    item("notifications"),
    item("account"),
    ...(scope.severalServers ? [item("servers")] : []),
    ...(scope.hosting === null
      ? []
      : [{ kind: "group" as const, label: "Hosting", sub: scope.hosting }, item("rooms"), item("invites"), item("people"), item("emoji"), item("server")]),
  ];
}

/** The sections that exist for this scope, in order. */
export function settingsKeys(scope: SettingsScope): SettingsKey[] {
  return settingsEntries(scope).flatMap((entry) => (entry.kind === "item" ? [entry.key] : []));
}

/** The section to show: the one asked for if it exists here, otherwise the first. */
export function showable(scope: SettingsScope, wanted: SettingsKey): SettingsKey {
  const keys = settingsKeys(scope);
  return keys.includes(wanted) ? wanted : (keys[0] ?? "profile");
}

/** Each section's heading and the sentence under it. */
export function sectionLead(key: SettingsKey, scope: SettingsScope): string {
  switch (key) {
    case "profile":
      // Each server has its own you (#719): the picker above the sections says which.
      return scope.severalServers
        ? `Who you are on ${scope.server ?? "this server"}. Each of your servers has its own name, status and look.`
        : "Who you are here, what you're up to, and how your name looks.";
    case "appearance":
      return `Make yourself comfortable. These choices stay on ${scope.phone === true ? "this phone" : "this computer"}.`;
    case "windows":
      return "How Linger sits on your desktop.";
    case "sound":
      return scope.phone === true ? "Choose your chimes." : "Choose your notification chimes. To silence people in voice, use deafen.";
    case "notifications":
      return scope.phone === true
        ? "What reaches this phone while Linger is closed, server by server. The phone's own settings still have the last word."
        : "Desktop banners for DMs, mentions and the people you choose, and cards when somebody arrives.";
    case "account":
      return scope.phone === true ? "Your password, your archive and this phone." : "Your password, your archive, updates and this computer.";
    case "servers":
      return "Each server is its own account: its own you, its own look. The order is yours; nothing reshuffles by activity.";
    case "rooms":
      return `You ${scope.cohost === true ? "co-host" : "host"} ${scope.hosting ?? "this server"}. What you change here changes it for everyone.`;
    case "invites":
      return "A link lets somebody make an account here. Make one for the person you're asking.";
    case "people":
      return "Manage who can use this server. Removing someone asks you first.";
    case "emoji":
      return "Pictures everyone here can put in a message by name, like :party_parrot:.";
    case "server":
      // Only the host sees the version and the backups (#424, #582): who runs
      // the machine looks after it.
      return scope.cohost === true ? "Its name and color as everyone sees them." : "The version it runs, its backups, and its name and color as everyone sees them.";
  }
}

/** Every heading inside the sections, in one place for the casing test. */
export const HEADINGS = {
  who: "Who You Are",
  status: "Your Status",
  clock: "Your Local Time",
  look: "Make Yourself at Home",
  theme: "Theme",
  size: "Interface Size",
  textSize: "Text Size",
  appIcon: "App Icon",
  names: "Names",
  list: "Your List",
  reactions: "Reactions",
  conversations: "Conversations Open",
  closing: "When You Close Your List",
  chimes: "A Familiar Little Sound",
  phonePush: "Phone Notifications",
  phoneRooms: "Rooms on This Phone",
  phonePlaces: "Rooms and Boards on This Phone",
  follows: "People You Follow",
  voice: "Voice",
  banners: "Desktop Notifications",
  arrivals: "Arrivals",
  password: "Password",
  elsewhere: "Signing in Elsewhere",
  signIns: "Where You're Signed In",
  archive: "Take Everything with You",
  updates: "Updates",
  computer: "This Computer",
  phone: "This Phone",
  deleteAccount: "Delete Your Account",
  newRoom: "New Room",
  newPlace: "New Room or Board",
  rooms: "Your Rooms, in Order",
  places: "Your Rooms and Boards, in Order",
  newInvite: "New Invite",
  links: "Links You Have Made",
  members: "Members",
  signInLinks: "Sign-in Links",
  removed: "Removed",
  blocked: "Blocked",
  reports: "Reports",
  addEmoji: "Add Emoji",
  emoji: "This Server's Emoji",
  serverVersion: "Version",
  backups: "Backups",
  disk: "Disk Space",
  serverName: "Name",
  accent: "Accent",
} as const;

/**
 * What Settings → Hosting → Server says about the nightly copy of the
 * database (#582), and whether it's a problem.
 */
export function backupLine(health: ServerHealth, now: number): { words: string; problem: boolean } {
  if (!health.backups) {
    return { words: "The nightly copy is off on this server (LINGER_BACKUPS=off), so back it up another way.", problem: false };
  }
  const last = health.last_backup_at;
  if (last === null) {
    return health.backup_overdue
      ? { words: "No copy has worked yet. The server's log says why.", problem: true }
      : { words: "No copy yet. The first is made a few minutes after the server starts.", problem: false };
  }
  const when = setWhen(last, now);
  return health.backup_overdue
    ? { words: `The last copy was made ${when}, and none has worked since. The server's log says why.`, problem: true }
    : { words: `The last copy was made ${when}.`, problem: false };
}

/**
 * What Settings → Hosting → Server says about the bucket the nightly copies
 * also go to (#614), or null when the host hasn't named one.
 */
export function bucketLine(health: ServerHealth, now: number): { words: string; problem: boolean } | null {
  const bucket = health.bucket;
  if (!bucket) return null;
  const sends = `Each copy also goes to the bucket ${bucket.name}.`;
  const last = bucket.last_sent_at;
  if (last === null) {
    return bucket.overdue
      ? { words: `${sends} None has reached it yet. The server's log says why.`, problem: true }
      : { words: `${sends} The server looks at it a few minutes after it starts.`, problem: false };
  }
  const when = setWhen(last, now);
  return bucket.overdue
    ? { words: `${sends} The newest got there ${when}, and none has since. The server's log says why.`, problem: true }
    : { words: `${sends} The newest got there ${when}.`, problem: false };
}

/** The small words a title leaves lower case unless they start or end it. */
const MINOR = new Set(["a", "an", "and", "at", "for", "in", "of", "on", "or", "the", "to", "with"]);

/** Whether a heading is in title case: every word capitalized except the small ones inside it. */
export function isTitleCase(text: string): boolean {
  const words = text.split(/\s+/).filter((word) => /[a-z]/i.test(word));
  return words.every((word, index) => {
    const bare = word.replace(/[^A-Za-z']/g, "");
    if (bare === "") return true;
    if (index > 0 && index < words.length - 1 && MINOR.has(bare.toLowerCase())) return bare === bare.toLowerCase();
    const first = bare[0] ?? "";
    return first === first.toUpperCase();
  });
}

// ---------------------------------------------------------------------------
// Sound

/** Each chime's name, what it's for, and the cue its Play button sounds (SND-1, SND-4). */
export const CHIMES: readonly { category: SoundCategory; label: string; hint: string; cue: SoundCue }[] = [
  { category: "voice", label: "Voice joins, leaves and moves", hint: "Your voice session, and the people joining or leaving it.", cue: "peer-join" },
  { category: "controls", label: "Mute and deafen controls", hint: "A quiet confirmation when you mute, unmute or deafen.", cue: "unmute" },
  { category: "dms", label: "DM messages", hint: "A soft note for a new personal message.", cue: "dm" },
  { category: "rooms", label: "Room messages", hint: "Off by default. Your conversations don't need to compete for attention.", cue: "room" },
  { category: "knocks", label: "Knocks", hint: "Two gentle taps when someone wants your attention.", cue: "knock" },
  { category: "door", label: "Door chime", hint: "Off by default. A soft ding-dong when somebody comes into a room, at most once every five minutes for each person.", cue: "door" },
  { category: "shares", label: "Someone starts or stops sharing a screen", hint: "Two soft chords for everybody in voice when somebody starts sharing their screen, and the same stepping down when they stop, each at most once a minute for each person. You hear yours too.", cue: "share" },
  { category: "watchers", label: "Someone starts watching your screen", hint: "While you share your screen, a soft note when somebody starts watching it, at most once a minute for each person.", cue: "watcher" },
];

/** Every half hour of the day, plus a saved time that isn't on one, so the box never claims another. */
export function quietChoices(saved: number): number[] {
  const steps = Array.from({ length: (24 * 60) / QUIET_STEP_MINUTES }, (_, step) => step * QUIET_STEP_MINUTES);
  return steps.includes(saved) ? steps : [...steps, saved].sort((a, b) => a - b);
}

// ---------------------------------------------------------------------------
// Voice devices

/** The empty value means "the system default", as `VoicePrefs` stores it (null). */
export const SYSTEM_DEFAULT = "";

/**
 * The choices for a microphone or speakers (VOICE-9): the system default
 * first, naming what it is right now; then what is plugged in; then a
 * remembered device that isn't, marked, so the choice is visible rather than
 * silently replaced.
 */
export function deviceOptions(present: readonly string[], fallback: string | null, saved: string | null): { value: string; label: string }[] {
  const options = [
    { value: SYSTEM_DEFAULT, label: fallback === null ? "System default" : `System default (${fallback})` },
    ...present.filter((name) => name !== SYSTEM_DEFAULT).map((name) => ({ value: name, label: name })),
  ];
  if (saved !== null && saved !== SYSTEM_DEFAULT && !present.includes(saved)) options.push({ value: saved, label: `${saved} (not plugged in)` });
  return options;
}

// ---------------------------------------------------------------------------
// Notifications

/** What a person's rules add up to, in words: everywhere, the rooms, or only mentions (NOTE-2). */
export function ruleSummary(rules: readonly NotifyRule[], person: UserId, rooms: readonly Room[]): string {
  const theirs = rules.filter((rule) => rule.target_user_id === person);
  if (theirs.some((rule) => rule.room_id === null)) return "everywhere";
  const named = rooms.filter((room) => theirs.some((rule) => rule.room_id === room.id));
  // A board is said by its name, without the # (SPEC §4.21).
  return named.length === 0 ? "only mentions" : named.map(placeWords).join(", ");
}

// ---------------------------------------------------------------------------
// Text limits

/** "12 left" once a field is within `warnAt` of its limit, "3 over" past it, otherwise nothing. */
export function leftOf(value: string, max: number, warnAt: number): string | null {
  const left = max - [...value.trim()].length;
  if (left < 0) return `${-left} over`;
  return left <= warnAt ? `${left} left` : null;
}

// ---------------------------------------------------------------------------
// A new room's slug (HOST-1, #221)

/**
 * The longest slug the server takes: `linger-core::limits::ROOM_SLUG_PATTERN`
 * is `^[a-z0-9-]{1,32}$`. ts-rs exports types, not constants, so the number
 * is written here. The server stays the judge of every slug, this one included.
 */
export const ROOM_SLUG_MAX = 32;

/** Latin letters with no decomposition to strip an accent from, and their plain spelling. */
const PLAIN_LETTERS: Record<string, string> = { ß: "ss", æ: "ae", œ: "oe", ø: "o", ł: "l", đ: "d", ð: "d", þ: "th", ı: "i" };

/**
 * The slug a room's name suggests, in the server's alphabet: `Screenshots and
 * Clips` is `screenshots-and-clips`, `Café` is `cafe`. Lower case; spaces and
 * punctuation become single dashes, with none at either end; an apostrophe
 * joins its word (`Matt's` is `matts`); an accent drops to its plain letter;
 * anything with no plain form (emoji and other symbols, other scripts) is left
 * out. Longer than `ROOM_SLUG_MAX`, it ends on the last whole word that fits,
 * unless that would keep less than half, and then it's cut at the limit. A
 * name with nothing usable gives "", and the form says so rather than
 * inventing a slug.
 */
export function roomSlugOf(name: string): string {
  const slug = name
    // Symbols go first, before `™` can come apart into `TM` below.
    .replace(/\p{So}/gu, "")
    // Compatibility forms come apart into plain ones (`ﬁ`, full-width letters),
    // and an accented letter into its letter and the accent.
    .normalize("NFKD")
    .toLowerCase()
    .replace(/\p{M}/gu, "")
    .replace(/[ßæœøłđðþı]/g, (letter) => PLAIN_LETTERS[letter] ?? "")
    .replace(/['‘’ʼ]/g, "")
    .replace(/[\s\p{Z}\p{P}\p{Sm}\p{Sc}^`]+/gu, "-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/-{2,}/g, "-")
    .replace(/^-|-$/g, "");
  if (slug.length <= ROOM_SLUG_MAX) return slug;
  // The last word end that fits: the dash right after it, at or before the limit.
  const end = slug.lastIndexOf("-", ROOM_SLUG_MAX);
  return end >= ROOM_SLUG_MAX / 2 ? slug.slice(0, end) : slug.slice(0, ROOM_SLUG_MAX);
}

/**
 * The New Room form's name and slug as they're typed. The slug follows the
 * name until it's typed in itself; emptied, it follows the name again.
 */
export interface RoomDraft {
  name: string;
  slug: string;
  follows: boolean;
}

export const NEW_ROOM_DRAFT: RoomDraft = { name: "", slug: "", follows: true };

export function nameTyped(draft: RoomDraft, name: string): RoomDraft {
  return { ...draft, name, slug: draft.follows ? roomSlugOf(name) : draft.slug };
}

export function slugTyped(draft: RoomDraft, slug: string): RoomDraft {
  return { ...draft, slug, follows: slug.trim() === "" };
}

/**
 * Leaving an emptied slug box fills it from the name again, so a box that
 * follows never sits empty while the name has something to give it.
 */
export function slugLeft(draft: RoomDraft): RoomDraft {
  return draft.follows ? { ...draft, slug: roomSlugOf(draft.name) } : draft;
}

/** The slug to send: the one typed in, or the name's while it follows. "" is nothing to send. */
export function draftSlug(draft: RoomDraft): string {
  return draft.follows ? roomSlugOf(draft.name) : draft.slug.trim();
}

/** The name has words but nothing a slug can use, so the slug box asks for one. */
export function slugNeeded(draft: RoomDraft): boolean {
  return draft.follows && draft.name.trim() !== "" && roomSlugOf(draft.name) === "";
}

// ---------------------------------------------------------------------------
// Invites (HOST-5)

export const INVITE_USES: readonly { label: string; uses: number | null }[] = [
  { label: "One person", uses: 1 },
  { label: "Five people", uses: 5 },
  { label: "Anyone", uses: null },
];

export const INVITE_EXPIRY: readonly { label: string; hours: number | null }[] = [
  { label: "A day", hours: 24 },
  { label: "A week", hours: 24 * 7 },
  { label: "Never", hours: null },
];
