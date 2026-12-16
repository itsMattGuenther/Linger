/**
 * The iPhone's share window (#820, SPEC §4.15).
 *
 * Sharing to Linger on an iPhone happens in a small program of its own inside
 * the share sheet (`gen/apple/ShareExtension/`): you pick a conversation
 * there, add a message if you like, and it uploads and posts as you, without
 * leaving the app you shared from. It can't run this page, so the app hands it
 * two things, through the App Group the two share:
 *
 * - **A sign-in of its own on each server** (`POST /auth/share-sign-in`,
 *   PROTOCOL §2), kept in the Keychain where it can read it. Its own, so the
 *   window and the app never spend each other's refresh token. Renewed well
 *   before it could expire, and signed out with the server.
 * - **The list it picks from**: each server's rooms, group DMs and people, as
 *   the list shows them, and Linger's colours, read from the design tokens
 *   here so the window looks like the app without a copy of them in Swift.
 *
 * The shapes below are the Swift side's `ShareList` (`ShareList.swift`). A
 * change to one is a change to the other, and `version` says which.
 */
import type { User } from "../../generated/User";
import { ApiError } from "../../lib/api";
import { markedName } from "../../lib/boards";
import { paletteKey } from "../../lib/names";
import type { ListModel } from "./list";

/** The list's shape, which `ShareList.swift` reads. */
export const SHARE_LIST_VERSION = 1;

/** Linger's colours for the window, each as `#rrggbbaa`. */
export interface ShareWindowTheme {
  /** The sheet itself: a popover's surface. */
  background: string;
  /** A row lifted off it, and the message box. */
  raised: string;
  /** The search box, sunk into it. */
  field: string;
  /** The chosen conversation's row. */
  chosen: string;
  /** The chosen row's edge. */
  chosenEdge: string;
  text: string;
  textSecondary: string;
  textMuted: string;
  hairline: string;
  /** The lamp: Send, and the chosen row's mark. */
  accent: string;
  onAccent: string;
  danger: string;
}

/** Each colour role, and the design token it's read from (`styles/tokens.css`). */
export const THEME_TOKENS: Record<keyof ShareWindowTheme, string> = {
  background: "--surface-popover",
  raised: "--surface-raised",
  field: "--surface-sunken",
  chosen: "--accent-wash-strong",
  chosenEdge: "--accent-edge",
  text: "--text-primary",
  textSecondary: "--text-secondary",
  textMuted: "--text-muted",
  hairline: "--hairline",
  accent: "--accent",
  onAccent: "--text-on-accent",
  danger: "--text-danger",
};

/**
 * Whether the window can send to a server: `ready` when its sign-in is kept;
 * `old` when the server is from before the share window's sign-in and needs
 * updating; `none` when there's no sign-in yet (the server couldn't be reached
 * to ask, say).
 */
export type ShareStatus = "ready" | "old" | "none";

export interface ShareWindowConversation {
  room_id: string;
  kind: "room" | "group" | "dm";
  /** As the list names it: a room's name as drawn after its "#" (`markedName`, #1008), a group's people, a DM's person. */
  name: string;
  /** People's colours, `#rrggbbaa`: a DM's person, a group's first three; none for a room. */
  colors: string[];
}

export interface ShareWindowServer {
  base_url: string;
  name: string;
  share: ShareStatus;
  conversations: ShareWindowConversation[];
}

export interface ShareWindowList {
  version: typeof SHARE_LIST_VERSION;
  /** When the app wrote it, in Unix milliseconds. */
  written_at: number;
  theme: ShareWindowTheme;
  servers: ShareWindowServer[];
}

/** One server's listing, as the list window has it. */
export interface ShareListing {
  id: string;
  name: string;
  model: ListModel;
}

/**
 * The list the window picks from: every server, its conversations in the
 * list's order (rooms, then group DMs, then the people you have a DM with), as
 * `shareTargets` gives the in-app picker. A group nobody else is in any more is
 * left out. `colorOf` turns a palette key into `#rrggbbaa`.
 */
export function shareWindowList(
  listings: readonly ShareListing[],
  status: ReadonlyMap<string, ShareStatus>,
  theme: ShareWindowTheme,
  colorOf: (key: string) => string,
  now: number,
): ShareWindowList {
  const colorsOf = (people: readonly User[]) => people.slice(0, 3).map((user) => colorOf(paletteKey(user) ?? "slate"));
  return {
    version: SHARE_LIST_VERSION,
    written_at: now,
    theme,
    servers: listings.map(({ id, name, model }): ShareWindowServer => {
      // A board takes a post, with a title, not a shared file on its own (SPEC §4.21).
      // A room's name goes as it's drawn after its "#", which the share
      // window puts before it: a room named "#music" has one (#1008).
      const rooms = model.rooms
        .filter((room) => room.board !== true)
        .map((room): ShareWindowConversation => ({ room_id: room.id, kind: "room", name: markedName({ kind: "room", name: room.name }), colors: [] }));
      const groups = model.groups
        .filter((group) => !group.last)
        .map((group): ShareWindowConversation => ({ room_id: group.id, kind: "group", name: group.label, colors: colorsOf(group.people.map((one) => one.user)) }));
      const people = [...model.people.here, ...model.people.away, ...model.people.offline];
      const dms = people.flatMap((row): ShareWindowConversation[] =>
        row.dm === null ? [] : [{ room_id: row.dm, kind: "dm", name: row.user.display_name, colors: colorsOf([row.user]) }],
      );
      return { base_url: id, name, share: status.get(id) ?? "none", conversations: [...rooms, ...groups, ...dms] };
    }),
  };
}

/** What the shell keeps for the window (`share_window.rs`). */
export interface ShareShell {
  /** When this server's window sign-in was last saved, by the app or the window renewing it; null when there's none. */
  savedAt(baseUrl: string): Promise<number | null>;
  /** When the app last asked this server for one (`RENEW_AFTER_MS`); null when it hasn't kept when. */
  askedAt(baseUrl: string): number | null;
  /** Keep that the app asked, and got one, at `now`. */
  asked(baseUrl: string, now: number): void;
  /** Keep a new one, answering with the one it replaced, to sign out. */
  save(baseUrl: string, refreshToken: string): Promise<string | null>;
  /** Stop keeping it, answering with it, to sign out. */
  forget(baseUrl: string): Promise<string | null>;
  /** Every server one is kept for. */
  kept(): Promise<string[]>;
  /** Write the list the window reads. */
  writeList(list: ShareWindowList): Promise<void>;
  /** The list as last written, as written; null when there's none. */
  readList(): Promise<string | null>;
}

/**
 * Asked for again this long after the app last asked. A sign-in lasts 30 days
 * from its last renewal (PROTOCOL §2), and the window renews only when somebody
 * shares, so the app keeps it from getting anywhere near.
 *
 * Counted from the asking, not from the window's last renewal (#1085): one
 * from before its server tied it to the phone's sign-in is a device of its own
 * in Where You're Signed In, and renewing it at each share would keep it so
 * for good. An app that hasn't kept when it asked asks once.
 */
export const RENEW_AFTER_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * The window renews as it starts to send, so one saved this lately may be
 * sending still. Replacing it signs it out, which would end a long share
 * because somebody looked at Linger meanwhile: it waits for a later look.
 */
export const IN_USE_MS = 60 * 60 * 1000;

/** A signed-in server, as far as the window's sign-in is concerned. */
export interface ShareServer {
  baseUrl: string;
  /** Ask for a sign-in of the window's own (`AuthedApi.shareSignIn`). */
  shareSignIn(): Promise<string>;
}

/** Whether the app is connected to the server a listing is of: the server has said who you are. */
export function connected(listing: ShareListing): boolean {
  return listing.model.me !== null;
}

/**
 * The servers the share window's list is written with (#825): every server
 * signed in here (`signedIn`, in the list's order, with those still being
 * reached and those waiting for a newer app), each as it is now if the app
 * is connected to it (`now`), or else as it was last written (`last`, read
 * from the file when the app starts, then what it wrote since). The
 * app lets go of a server's rooms and people a while into the background and
 * offline, and has none while connecting; written from that, the list had no
 * servers, and sharing from Photos a minute after leaving Linger said to sign
 * in. So only signing out takes a server off, and at once. One neither
 * connected to nor written yet is left out until it's connected. Each says
 * whether the window can send there as `status` has it now.
 */
export function shareWindowServers(
  signedIn: readonly string[],
  now: readonly ShareWindowServer[],
  last: readonly ShareWindowServer[],
  status: ReadonlyMap<string, ShareStatus>,
): ShareWindowServer[] {
  const fresh = new Map(now.map((server) => [server.base_url, server]));
  const before = new Map(last.map((server) => [server.base_url, server]));
  return [...new Set(signedIn)].flatMap((id) => {
    const server = fresh.get(id) ?? before.get(id);
    return server ? [{ ...server, share: status.get(id) ?? server.share }] : [];
  });
}

/**
 * The servers of the list as last written (`shareWindowServers`' `last`),
 * read back from the file when the app starts; none when there's nothing
 * there it can read. Signing out of every server writes an empty list, so
 * nothing of an account signed out of comes back from it.
 */
export function writtenServers(text: string | null): ShareWindowServer[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text ?? "null");
  } catch {
    return [];
  }
  if (typeof parsed !== "object" || parsed === null) return [];
  const list: Record<string, unknown> = { ...parsed };
  return list.version === SHARE_LIST_VERSION && Array.isArray(list.servers) ? list.servers.filter(isWrittenServer) : [];
}

const SHARE_STATUSES: readonly unknown[] = ["ready", "old", "none"] satisfies ShareStatus[];
const KINDS: readonly unknown[] = ["room", "group", "dm"] satisfies ShareWindowConversation["kind"][];

function isWrittenServer(value: unknown): value is ShareWindowServer {
  if (typeof value !== "object" || value === null) return false;
  const server: Record<string, unknown> = { ...value };
  return (
    typeof server.base_url === "string" &&
    typeof server.name === "string" &&
    SHARE_STATUSES.includes(server.share) &&
    Array.isArray(server.conversations) &&
    server.conversations.every(isWrittenConversation)
  );
}

function isWrittenConversation(value: unknown): value is ShareWindowConversation {
  if (typeof value !== "object" || value === null) return false;
  const conversation: Record<string, unknown> = { ...value };
  return (
    typeof conversation.room_id === "string" &&
    KINDS.includes(conversation.kind) &&
    typeof conversation.name === "string" &&
    Array.isArray(conversation.colors) &&
    conversation.colors.every((color) => typeof color === "string")
  );
}

/**
 * A queue for `keepShareSignIns`: each run starts once the one before it has
 * settled (#822). Two at once, a sign-out's run could finish before an older
 * run, still asking, saved what it got, which then stayed after the sign-out
 * it should have ended with. One at a time, the sign-out's run finds it kept,
 * and ends it.
 */
export function oneAtATime(): <T>(run: () => Promise<T>) => Promise<T> {
  let last: Promise<unknown> = Promise.resolve();
  return (run) => {
    const next = last.then(run);
    last = next.catch(() => undefined);
    return next;
  };
}

/**
 * Keep the window's sign-ins as the app's are: one for every server signed in
 * here, replaced `RENEW_AFTER_MS` after it was asked for, and signed out of a server the
 * app no longer is (`signedIn` counts one still being reached, or waiting for
 * a newer app, as signed in). Answers with whether the window can send to each
 * of `servers`. A replaced or forgotten sign-in is signed out (`logout`), best
 * effort. A server that doesn't know the endpoint is `old`; one that couldn't
 * be asked keeps what it had.
 */
export async function keepShareSignIns(
  servers: readonly ShareServer[],
  signedIn: ReadonlySet<string>,
  shell: ShareShell,
  logout: (baseUrl: string, refreshToken: string) => Promise<void>,
  now: number,
): Promise<Map<string, ShareStatus>> {
  const status = new Map<string, ShareStatus>();
  for (const server of servers) {
    const saved = await shell.savedAt(server.baseUrl);
    const asked = shell.askedAt(server.baseUrl);
    const due = asked === null || now - asked >= RENEW_AFTER_MS;
    if (saved !== null && (!due || now - saved < IN_USE_MS)) {
      status.set(server.baseUrl, "ready");
      continue;
    }
    try {
      const token = await server.shareSignIn();
      const replaced = await shell.save(server.baseUrl, token);
      if (replaced !== null) await logout(server.baseUrl, replaced).catch(() => undefined);
      // The Keychain may refuse: then the new one is signed out again, not left
      // about, and the one before, if there was one, goes on until a later look.
      const kept = await shell.savedAt(server.baseUrl);
      if (kept === saved) {
        await logout(server.baseUrl, token).catch(() => undefined);
        status.set(server.baseUrl, saved !== null ? "ready" : "none");
        continue;
      }
      shell.asked(server.baseUrl, now);
      status.set(server.baseUrl, "ready");
    } catch (error) {
      if (error instanceof ApiError && error.code === "NOT_FOUND") status.set(server.baseUrl, "old");
      // Couldn't ask now: one still within its 30 days goes on working.
      else status.set(server.baseUrl, saved !== null ? "ready" : "none");
    }
  }
  for (const baseUrl of await shell.kept()) {
    if (signedIn.has(baseUrl)) continue;
    const token = await shell.forget(baseUrl);
    if (token !== null) await logout(baseUrl, token).catch(() => undefined);
  }
  return status;
}

/** A colour as `#rrggbbaa`, from the four 0–255 values a canvas gives back. */
export function hexOf([red, green, blue, alpha]: readonly number[]): string {
  return `#${[red, green, blue, alpha].map((value) => Math.round(value ?? 0).toString(16).padStart(2, "0")).join("")}`;
}

/** Turns CSS colours into `#rrggbbaa`, until `done`. */
export interface ColorReader {
  read(value: string): string;
  done(): void;
}

/**
 * Read CSS colours (a token, `var(--name-azure)`, an `oklch(…)`) as
 * `#rrggbbaa`, which the Swift side can read: each is set on an element here
 * to resolve it, then painted on a one-pixel canvas, which gives it back in
 * sRGB whatever colour space it was written in.
 */
export function colorReader(document: Document): ColorReader {
  const probe = document.createElement("span");
  probe.style.display = "none";
  document.body.append(probe);
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const paint = canvas.getContext("2d", { willReadFrequently: true });
  return {
    read(value) {
      probe.style.color = "";
      probe.style.color = value;
      const resolved = getComputedStyle(probe).color;
      if (!paint) return "#00000000";
      paint.clearRect(0, 0, 1, 1);
      paint.fillStyle = "#000000";
      paint.fillStyle = resolved;
      paint.fillRect(0, 0, 1, 1);
      return hexOf([...paint.getImageData(0, 0, 1, 1).data]);
    },
    done() {
      probe.remove();
    },
  };
}

/** Linger's colours for the window, read from the design tokens as they are now. */
export function readTheme(reader: ColorReader): ShareWindowTheme {
  const read = (role: keyof ShareWindowTheme) => reader.read(`var(${THEME_TOKENS[role]})`);
  return {
    background: read("background"),
    raised: read("raised"),
    field: read("field"),
    chosen: read("chosen"),
    chosenEdge: read("chosenEdge"),
    text: read("text"),
    textSecondary: read("textSecondary"),
    textMuted: read("textMuted"),
    hairline: read("hairline"),
    accent: read("accent"),
    onAccent: read("onAccent"),
    danger: read("danger"),
  };
}

/** A person's colour, from their palette key, as the list's markers draw it. */
export function nameColor(reader: ColorReader, key: string): string {
  return reader.read(`var(--name-${key})`);
}
