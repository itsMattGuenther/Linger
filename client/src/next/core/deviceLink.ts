/**
 * Add Another Device (#1086, SPEC §4.23), on the device that's signed in:
 * making a code, hearing what became of it, and the words of the question.
 * The new device's half is in core/signin.ts.
 */
import type { DeviceKind } from "../../generated/DeviceKind";
import type { DeviceLink } from "../../generated/DeviceLink";
import type { DeviceLinkState } from "../../generated/DeviceLinkState";
import { ApiError, TransportError } from "../../lib/api";
import { nameOf } from "./signIns";

/** What asking for a code came to: one, a server from before there were any, or what went wrong in words. */
export type MadeCode = { kind: "made"; link: DeviceLink } | { kind: "outdated" } | { kind: "problem"; words: string };

/** A server from before #1086 has no codes, and answers `NOT_FOUND`. */
export async function makeCode(api: { makeDeviceLink(): Promise<DeviceLink> }): Promise<MadeCode> {
  try {
    return { kind: "made", link: await api.makeDeviceLink() };
  } catch (error: unknown) {
    if (error instanceof ApiError && error.code === "NOT_FOUND") return { kind: "outdated" };
    const words = error instanceof ApiError || error instanceof TransportError ? error.message : "Couldn't make a code.";
    return { kind: "problem", words };
  }
}

/** Where the code has got to, or null when the server couldn't be asked: the code may still be good. */
export async function codeState(api: { deviceLink(): Promise<DeviceLinkState> }): Promise<DeviceLinkState | null> {
  try {
    return await api.deviceLink();
  } catch {
    return null;
  }
}

/** How long a code works (`DEVICE_LINK_TTL_MINS` on the server). */
const GOOD_FOR_MS = 15 * 60_000;
const KEY = "linger.next.deviceCode.";

/**
 * A code on show, with when it was made by this device's own clock. The
 * server's `expires_at` is by the server's clock, which can be minutes away
 * from this one, so the two are never compared.
 */
interface Kept {
  code: string;
  madeAt: number;
}

/** The codes of a page whose storage refuses. One here is newer than anything in storage. */
const here = new Map<string, Kept>();

function kept(server: string): Kept | null {
  const held = here.get(server);
  if (held !== undefined) return held;
  try {
    const read: unknown = JSON.parse(localStorage.getItem(KEY + server) ?? "null");
    if (typeof read !== "object" || read === null || !("code" in read) || !("madeAt" in read)) return null;
    const { code, madeAt } = read;
    return typeof code === "string" && typeof madeAt === "number" ? { code, madeAt } : null;
  } catch {
    return null;
  }
}

/**
 * The code a server's block is showing. Kept on this device rather than in the
 * page, because people close Settings while their phone gets the app: opened
 * again, it goes back to the code the phone has just used, and to the question.
 * Nobody gets in by reading it there, since that takes the yes.
 */
export function codeShowing(server: string, now: number): string | null {
  const held = kept(server);
  if (held === null) return null;
  if (now - held.madeAt < GOOD_FOR_MS) return held.code;
  showCode(server, null, now);
  return null;
}

/** Show a code, just made, or null once it has ended. */
export function showCode(server: string, code: string | null, now: number): void {
  here.delete(server);
  try {
    if (code === null) localStorage.removeItem(KEY + server);
    else localStorage.setItem(KEY + server, JSON.stringify({ code, madeAt: now } satisfies Kept));
  } catch {
    // Storage refused: the code lasts as long as this page does.
    if (code !== null) here.set(server, { code, madeAt: now });
  }
}

/** A device wanting in, for the middle of a sentence: "an iPhone", "a Windows computer". It's only what the device said it is. */
export function aDevice(device: DeviceKind | null): string {
  const name = nameOf(device);
  if (name === "Another device") return "another device";
  return `${/^[aeiou]/i.test(name) ? "an" : "a"} ${name}`;
}

/** Where to look for the number: what the person is holding, if the device said. */
export function whichScreen(device: DeviceKind | null): string {
  switch (device) {
    case "iphone":
    case "android":
      return "the phone in your hand";
    case "windows":
    case "mac":
    case "linux":
      return "the computer in front of you";
    default:
      return "the device in front of you";
  }
}

/** "An iPhone", to start a sentence with. */
export function sentenceStart(words: string): string {
  return words.charAt(0).toUpperCase() + words.slice(1);
}
