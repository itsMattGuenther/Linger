/**
 * Signing in, in the new client (parity SIGN-1…6): a person arrives holding a
 * link, not a model of servers and invite codes, so the first thing is one
 * box, and what they paste decides the next form: sign in, join from an
 * invite, set up a brand new server, or wait for another of their own devices
 * to let this one in (#1086). The rules here are pure; the list
 * window asks the server (app/signin/SignInView.tsx and its wiring).
 */
import type { AuthResponse } from "../../generated/AuthResponse";
import type { DeviceLinkClaim } from "../../generated/DeviceLinkClaim";
import type { DeviceLinkWait } from "../../generated/DeviceLinkWait";
import type { LoginRequest } from "../../generated/LoginRequest";
import type { RegisterRequest } from "../../generated/RegisterRequest";
import type { SetupRequest } from "../../generated/SetupRequest";
import type { UseSignInLinkRequest } from "../../generated/UseSignInLinkRequest";
import { displayNameProblem, lookAlikeIn, MIN_PASSWORD_CHARS, type NameSaid } from "../../lib/account";
import { ApiError, TransportError } from "../../lib/api";
import { addDeviceLink, addressReach, type PastedLink, parsePastedLink, signInAddress } from "../../lib/link";
import { needsNewerApp } from "../../lib/updates";
import { showCode } from "./deviceLink";

/** Where the flow is. */
export type SignInStep =
  | { kind: "paste" }
  | { kind: "login"; baseUrl: string; serverName: string | null }
  | { kind: "register"; baseUrl: string; code: string; serverName: string | null }
  | { kind: "setup"; baseUrl: string; token: string }
  /** A sign-in link the host made (#581): choose a new password for `username`. */
  | { kind: "newPassword"; baseUrl: string; code: string; serverName: string | null; username: string; madeBy: string | null }
  /** Another of your devices showed a code and this one used it (#1086): waiting for the yes, with the number both show. */
  | { kind: "letIn"; baseUrl: string; serverName: string; username: string; ticket: string; number: number };

/** What was pasted, read, or why it can't be. */
export function readPasted(raw: string): { link: PastedLink } | { problem: string } {
  const link = parsePastedLink(raw);
  return link ? { link } : { problem: "That doesn't look like a server address or a link." };
}

/**
 * A username as the server keeps it: trimmed, lowercase, and without the `@`
 * the app writes it with (#1059). Settings says "sign in as @matt", and a
 * username never holds an `@` or a space (`USERNAME_PATTERN`), so a typed
 * `@` and any spaces after it are dropped: "@ matt" is matt.
 */
export function usernameOf(typed: string): string {
  return typed.trim().replace(/^@\s*/, "").toLowerCase();
}

export function loginReady(username: string, password: string): boolean {
  return usernameOf(username) !== "" && password !== "";
}

/**
 * A new password, long enough and typed the same twice (#1014): one typed
 * once, with a typo, is one nobody knows, and locks its owner out of the
 * account it just made.
 */
export function newPasswordReady(password: string, again: string): boolean {
  return password.length >= MIN_PASSWORD_CHARS && password === again;
}

export function registerReady(username: string, displayName: string, password: string, again: string): boolean {
  return usernameOf(username) !== "" && displayName.trim() !== "" && displayNameProblem(displayName) === null && newPasswordReady(password, again);
}

export function setupReady(serverName: string, username: string, displayName: string, password: string, again: string): boolean {
  return serverName.trim() !== "" && registerReady(username, displayName, password, again);
}

export { displayNameProblem, MIN_PASSWORD_CHARS, type NameSaid };

/**
 * What the sign-in screen says when this device can't keep a sign-in (SIGN-9,
 * #702): what it means for you, in plain words. The system's own reason is
 * D-Bus and platform jargon, and was most of what a new person read on the
 * first screen, so it never goes in the sentence: the screen puts it on the
 * line's tooltip, as the list's foot does (`core/notes.ts`). `device` is
 * `thisDevice` (`core/phone.ts`). On Linux a keyring is something you can
 * turn on, so there it says how (`isLinuxApp`); on Windows, a Mac or a phone
 * the store is part of the system, and there's nothing to suggest.
 */
export function keyringWords(device: string, linux: boolean): string {
  const said = `Linger can't remember your sign-in on ${device}, so you'll sign in each time it starts.`;
  return linux ? `${said} Turning on a keyring, such as GNOME Keyring or KWallet, fixes that.` : said;
}

/** The server calls that decide which form comes after the paste box. */
export interface Door {
  setupPreview(token: string): Promise<{ valid: boolean }>;
  invitePreview(code: string): Promise<{ valid: boolean; server_name: string | null }>;
  signInLinkPreview(code: string): Promise<{ valid: boolean; server_name: string | null; username: string | null; made_by: string | null }>;
  /** Use a code another of your devices is showing (#1086): the first ticket to ask has it, and is told the same each time it asks. */
  claimDeviceLink(code: string, ticket: string): Promise<DeviceLinkClaim>;
  /** Whether anything answers, and the oldest app release it works with (#793). */
  health(): Promise<{ oldestClient: string | null }>;
}

/**
 * What the paste box says when the server needs a newer app than this one
 * (#793), before any form asks for a password: no form here could work.
 * Words true for any copy, however it's updated.
 */
export function newerAppWords(oldest: string): string {
  return `This server needs a newer Linger. It works with Linger ${oldest} or newer. Update Linger, then try again.`;
}

/** A code that can't be used (#1086), as what to do about it. Null for anything else that went wrong. */
function codeRefused(caught: unknown, baseUrl: string): string | null {
  if (!(caught instanceof ApiError)) return null;
  switch (caught.code) {
    // The one that matters: somebody may have read the code off a screen and
    // got there first, and the other device is asking about *their* device.
    case "DEVICE_LINK_USED":
      return "Another device has already used that code. If your other device is asking about it, press Don't allow there, then make a new code.";
    case "DEVICE_LINK_INVALID":
      return "That code doesn't work any more. A code works once, for 15 minutes. Make a new one on your other device.";
    case "NOT_FOUND":
      return `This server needs an update before a code can sign you in. Enter ${signInAddress(baseUrl)} here instead, and sign in with your password.`;
    default:
      return null;
  }
}

/**
 * This device's ticket for each link it has used, or is about to. Kept from
 * before the first ask, because the reply to that one can be lost, and the same
 * link can be opened twice. Asking again with another ticket would be told that
 * somebody else had the code, when it was this device all along. Kept here
 * because the sign-in screen, and its actions, are new each time a link opens.
 */
const tickets = new Map<string, string>();

/** 32 random bytes, in hex: a ticket nobody could guess, since it collects a sign-in. */
function ticketFor(link: string): string {
  const kept = tickets.get(link);
  if (kept !== undefined) return kept;
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const ticket = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  tickets.set(link, ticket);
  return ticket;
}

/** Cancel was pressed, so this ticket's sign-in isn't wanted. At once, so the same link can't go back to a wait that's ending. */
export function forgetTicket(ticket: string): void {
  for (const [link, held] of tickets) if (held === ticket) tickets.delete(link);
}

/** The end of an add link on its own, `k7qf-m2xd`: the part a phone shows biggest, and so the part somebody types alone. */
const CODE_ALONE = /^\s*[a-hjkmnp-z2-9]{4}-[a-hjkmnp-z2-9]{4}\s*$/i;

/**
 * Which form a paste leads to, asking the server at that address: a setup
 * link that still works leads to setting the server up, a live invite to
 * joining, and a bare address to signing in once something answers there.
 * First of all, a server that needs a newer app than `version` says so
 * (#793), whatever was pasted, so nobody types a password into a form that
 * can't work. A link asks `/health` only when this copy knows its version;
 * a bare address asks it anyway, to know something answers.
 */
export async function stepFor(
  pasted: string,
  doorAt: (baseUrl: string) => Door,
  version: string | null = null,
): Promise<{ step: SignInStep } | { problem: string }> {
  const read = readPasted(pasted);
  if ("problem" in read) return read;
  const { link } = read;
  const door = doorAt(link.baseUrl);
  try {
    if (link.kind === "server") {
      const { oldestClient } = await door.health();
      if (needsNewerApp(version, oldestClient) && oldestClient !== null) return { problem: newerAppWords(oldestClient) };
      return { step: { kind: "login", baseUrl: link.baseUrl, serverName: null } };
    }
    // A link: no answer here says nothing; its own preview says whether
    // anybody's there.
    if (version !== null) {
      const said = await door.health().catch(() => null);
      const oldestClient = said?.oldestClient ?? null;
      if (needsNewerApp(version, oldestClient) && oldestClient !== null) return { problem: newerAppWords(oldestClient) };
    }
    if (link.kind === "setup") {
      const preview = await door.setupPreview(link.token);
      return preview.valid
        ? { step: { kind: "setup", baseUrl: link.baseUrl, token: link.token } }
        : { problem: "That setup link has already been used. Restart the server for a new one." };
    }
    if (link.kind === "invite") {
      const preview = await door.invitePreview(link.code);
      return preview.valid
        ? { step: { kind: "register", baseUrl: link.baseUrl, code: link.code, serverName: preview.server_name } }
        : { problem: "That invite isn't good anymore. Ask for a new one." };
    }
    if (link.kind === "add") {
      const ticket = ticketFor(addDeviceLink(link.baseUrl, link.code));
      const { server_name, username, number } = await door.claimDeviceLink(link.code, ticket);
      return { step: { kind: "letIn", baseUrl: link.baseUrl, serverName: server_name, username, ticket, number } };
    }
    const preview = await door.signInLinkPreview(link.code);
    return preview.valid && preview.username !== null
      ? {
          step: {
            kind: "newPassword",
            baseUrl: link.baseUrl,
            code: link.code,
            serverName: preview.server_name,
            username: preview.username,
            madeBy: preview.made_by,
          },
        }
      : { problem: "That sign-in link doesn't work any more. It works once, for a day. Ask the host for a new one." };
  } catch (caught) {
    if (link.kind === "server" && caught instanceof TransportError && CODE_ALONE.test(pasted)) {
      return { problem: "That's only the end of the link. Type all of it, starting with the server's address." };
    }
    return { problem: (link.kind === "add" ? codeRefused(caught, link.baseUrl) : null) ?? problemIn(caught) };
  }
}

/** Anything thrown on the way in, as a sentence worth showing. The server's own errors are already in words. */
export function problemIn(caught: unknown): string {
  return caught instanceof Error && caught.message !== "" ? caught.message : "Something went wrong.";
}

/** Everything on the way in to a server: `PublicApi` in the app, a fake in tests. */
export interface Entrance extends Door {
  login(request: LoginRequest): Promise<AuthResponse>;
  register(request: RegisterRequest): Promise<AuthResponse>;
  setup(request: SetupRequest): Promise<AuthResponse>;
  redeemSignInLink(request: UseSignInLinkRequest): Promise<AuthResponse>;
  /** Whether the other device has said yes (#1086). */
  waitDeviceLink(ticket: string): Promise<DeviceLinkWait>;
  logout(refreshToken: string): Promise<void>;
}

/** How often a new device asks whether it's been let in, and a signed-in one whether its code has been used (#1086). */
export const ASK_EVERY_MS = 2_000;

/** Waiting to be let in, for as long as the screen that shows it is there. */
export interface LetInWait {
  /** The screen has gone: stop asking. */
  left: boolean;
  /** It went because Cancel was pressed, so a yes already on its way isn't wanted. */
  cancelled: boolean;
  /** Whether the last try got through. */
  onReached: (reached: boolean) => void;
}

/**
 * What the sign-in screen asks for; each answers with the problem in words, or
 * null once signed in. Joining can also answer that the display name looks
 * like somebody's already here (#574), which the form says on that field.
 */
export interface SignInActions {
  /** Read what was pasted and ask the server which form comes next. */
  check: (pasted: string) => Promise<{ step: SignInStep } | { problem: string }>;
  login: (baseUrl: string, username: string, password: string) => Promise<string | null>;
  /** `serverName` is the invite's name for the server, for the note to keep (#1087). */
  register: (baseUrl: string, code: string, serverName: string | null, username: string, displayName: string, password: string) => Promise<NameSaid>;
  setup: (baseUrl: string, token: string, serverName: string, username: string, displayName: string, password: string) => Promise<string | null>;
  /** A sign-in link (#581): set a new password and sign in. */
  newPassword: (baseUrl: string, code: string, password: string) => Promise<string | null>;
  /**
   * Wait for another of your devices to let this one in (#1086), and sign in
   * once it has. Goes on through a lost signal: the server keeps the answer
   * until the code's time is up.
   */
  letIn: (baseUrl: string, ticket: string, wait: LetInWait) => Promise<string | null>;
}

/**
 * What somebody who just made an account keeps, to get in on their next device
 * (#1087): the server's address, which most people only ever saw inside an
 * invite, and their username there. Shown once, and kept by nobody but them.
 */
export interface NoteToKeep {
  /** The server it's for, by its `baseUrl`. */
  server: string;
  /** What to call the server: its address, when it gave no name. */
  name: string;
  address: string;
  /** Your username there, as the server has it. */
  username: string;
}

/** The note for a new account, or null where no other device could use it: an address only this one has. */
export function noteToKeep(baseUrl: string, serverName: string | null, username: string): NoteToKeep | null {
  if (addressReach(baseUrl) === "device") return null;
  const address = signInAddress(baseUrl);
  const name = serverName?.trim() ?? "";
  return { server: baseUrl, name: name === "" ? address : name, address, username };
}

/**
 * The note on show once a sign-in to `server` has worked, with `note` if it
 * made an account. One that didn't takes away only that server's own: two
 * sign-ins can overlap, and the other's note is shown once, so it stays until
 * it's been read.
 */
export function noteAfter(held: NoteToKeep | null, server: string, note: NoteToKeep | null): NoteToKeep | null {
  return note ?? (held?.server === server ? null : held);
}

/** The note as plain text, one thing to a line. An address that stands in for the name isn't written twice. */
export function noteWords({ name, address, username }: NoteToKeep): string {
  return [`${name} on Linger`, ...(name === address ? [] : [address]), `@${username}`].join("\n");
}

/**
 * The sign-in screen's actions, against the server at each address. A
 * sign-in that works is handed to `signedIn`, which keeps it (the owner's
 * sessions), with the note to keep when it came of making an account (#1087);
 * anything that fails comes back as a sentence. `version` is this
 * copy's (`thisVersion` in lib/updates.ts), for a server that needs a newer
 * one (#793); null where it can't be read, which never blocks.
 */
export function signInActions(
  entranceAt: (baseUrl: string) => Entrance,
  signedIn: (baseUrl: string, auth: AuthResponse, note: NoteToKeep | null) => Promise<void>,
  version: () => Promise<string | null> = () => Promise.resolve(null),
): SignInActions {
  /** `made`: this makes an account, on a server of that name. */
  const enter = async <Said>(
    baseUrl: string,
    attempt: (entrance: Entrance) => Promise<AuthResponse>,
    said: (caught: unknown) => Said,
    made?: { serverName: string | null },
  ): Promise<Said | null> => {
    try {
      const auth = await attempt(entranceAt(baseUrl));
      // A code this device still shows is from the sign-in before this one,
      // maybe somebody else's, and this one can't answer for it (#1086).
      showCode(baseUrl, null, Date.now());
      await signedIn(baseUrl, auth, made ? noteToKeep(baseUrl, made.serverName, auth.user.username) : null);
      return null;
    } catch (caught) {
      return said(caught);
    }
  };
  const nameSaid = (caught: unknown): NameSaid => {
    const onName = lookAlikeIn(caught);
    return onName === null ? problemIn(caught) : { onName };
  };
  return {
    check: async (pasted) => stepFor(pasted, entranceAt, await version()),
    login: (baseUrl, username, password) => enter(baseUrl, (entrance) => entrance.login({ username: usernameOf(username), password }), problemIn),
    register: (baseUrl, code, serverName, username, displayName, password) =>
      enter(
        baseUrl,
        (entrance) => entrance.register({ invite_code: code, username: usernameOf(username), display_name: displayName.trim(), password }),
        nameSaid,
        { serverName },
      ),
    setup: (baseUrl, token, serverName, username, displayName, password) =>
      enter(
        baseUrl,
        (entrance) => entrance.setup({ token, server_name: serverName.trim(), username: usernameOf(username), display_name: displayName.trim(), password }),
        problemIn,
        { serverName },
      ),
    newPassword: (baseUrl, code, password) => enter(baseUrl, (entrance) => entrance.redeemSignInLink({ code, new_password: password }), problemIn),
    letIn: async (baseUrl, ticket, wait) => {
      const entrance = entranceAt(baseUrl);
      // Cancel was pressed. If the last answer was lost, it may have been the
      // yes, and then there's a sign-in that nobody holds: so ask once more,
      // and end it rather than leave it in the person's list. After an answer
      // that got through there's nothing to end, since the server makes the
      // sign-in only when it's asked for, and asking again would make one.
      const cancelled = async (last: DeviceLinkWait | null): Promise<null> => {
        const said = last ?? (await askedToWait(entrance, ticket));
        if (said?.state === "in") await entrance.logout(said.auth.refresh_token).catch(() => undefined);
        return null;
      };
      for (;;) {
        const said = await askedToWait(entrance, ticket);
        if (wait.cancelled) return cancelled(said);
        // Gone for some other reason, such as the same link opened again: that
        // goes back to this ticket, and the server gives a ticket the same
        // answer again, so nothing is lost.
        if (wait.left) return null;
        if (said?.state === "in") return enter(baseUrl, () => Promise.resolve(said.auth), problemIn);
        if (said?.state === "refused") return "Your other device said no. If that was a mistake, make a new code there.";
        if (said?.state === "gone") return "That code ran out, or was stopped on your other device. Make a new one there.";
        wait.onReached(said !== null);
        await new Promise((resolve) => setTimeout(resolve, ASK_EVERY_MS));
        if (wait.cancelled) return cancelled(said);
        if (wait.left) return null;
      }
    },
  };
}

/**
 * One ask: what the server said, or null when it couldn't say, whether that's
 * no signal, a server restarting or one too busy. A server with no such
 * question has nothing waiting for anybody.
 */
async function askedToWait(entrance: Entrance, ticket: string): Promise<DeviceLinkWait | null> {
  try {
    return await entrance.waitDeviceLink(ticket);
  } catch (caught) {
    return caught instanceof ApiError && caught.code === "NOT_FOUND" ? { state: "gone" } : null;
  }
}
