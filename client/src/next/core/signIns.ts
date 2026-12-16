/**
 * Where you're signed in (#1085, SPEC §4.22), as Settings → Account & App says
 * it: asking the server, signing one out, and each one's words.
 */
import type { DeviceKind } from "../../generated/DeviceKind";
import type { SignIn } from "../../generated/SignIn";
import type { SignIns } from "../../generated/SignIns";
import { ApiError, TransportError } from "../../lib/api";
import { dayWhen, hitTime, setWhen } from "../../lib/time";
import { thisDevice } from "./phone";

/** What the server said: your sign-ins, that it's from before it could say, or what went wrong in words. */
export type SignInsAnswer = { kind: "list"; signIns: readonly SignIn[] } | { kind: "outdated" } | { kind: "problem"; words: string };

function inWords(error: unknown, fallback: string): string {
  return error instanceof ApiError || error instanceof TransportError ? error.message : fallback;
}

/** Ask a server where you're signed in. One from before #1085 has no such list, and answers `NOT_FOUND`. */
export async function askSignIns(api: { mySignIns(): Promise<SignIns> }): Promise<SignInsAnswer> {
  try {
    return { kind: "list", signIns: (await api.mySignIns()).sign_ins };
  } catch (error: unknown) {
    if (error instanceof ApiError && error.code === "NOT_FOUND") return { kind: "outdated" };
    return { kind: "problem", words: inWords(error, "Couldn't ask the server where you're signed in.") };
  }
}

/**
 * Sign one out: null once it is, or the problem in words. One that had ended
 * already, signed out on the device itself since the list was read, is signed
 * out, which is what was asked for.
 */
export async function endSignIn(api: { endSignIn(id: string): Promise<void> }, id: string): Promise<string | null> {
  try {
    await api.endSignIn(id);
    return null;
  } catch (error: unknown) {
    if (error instanceof ApiError && error.code === "NOT_FOUND") return null;
    return inWords(error, "Couldn't sign it out.");
  }
}

/** One sign-in as a row: what it is, a line about it, and whether it's the one you're on. */
export interface SignInRow {
  id: string;
  title: string;
  line: string;
  thisOne: boolean;
}

/**
 * A device of yours, named by its kind. A sign-in whose app hasn't said
 * (from before #1085, until it's updated), or said a kind this app is too old
 * to know, is another device.
 */
export function nameOf(device: DeviceKind | null): string {
  switch (device) {
    case "windows":
      return "Windows computer";
    case "mac":
      return "Mac";
    case "linux":
      return "Linux computer";
    case "iphone":
      return "iPhone";
    case "android":
      return "Android phone";
    default:
      return "Another device";
  }
}

/** What this device runs, for the line under "This computer", or null when it isn't known. */
function systemOf(device: DeviceKind | null): string | null {
  switch (device) {
    case "windows":
      return "Windows";
    case "mac":
      return "Mac";
    case "linux":
      return "Linux";
    case "iphone":
      return "iPhone";
    case "android":
      return "Android";
    default:
      return null;
  }
}

/**
 * Every sign-in as a row, in the server's order: this one, then the last used.
 * Two of one kind are told apart by their dates, down to the minute they signed
 * in when the dates alone read the same.
 */
export function signInRows(signIns: readonly SignIn[], now: number, phone: boolean): SignInRow[] {
  const rows = signIns.map((one): SignInRow => {
    if (one.this_one) {
      const here = thisDevice(phone);
      const system = systemOf(one.device);
      const line = system === null ? `Signed in ${setWhen(one.signed_in_at, now)}` : `${system}, since ${dayWhen(one.signed_in_at, now)}`;
      return { id: one.id, title: here.charAt(0).toUpperCase() + here.slice(1), line, thisOne: true };
    }
    return { id: one.id, title: nameOf(one.device), line: lineOf(one, now, setWhen(one.signed_in_at, now)), thisOne: false };
  });
  const said = (row: SignInRow) => `${row.title}\n${row.line}`;
  const alike = new Set(rows.map(said).filter((words, at, all) => all.indexOf(words) !== at));
  return rows.map((row, at) => {
    const one = signIns[at];
    return one && !row.thisOne && alike.has(said(row)) ? { ...row, line: lineOf(one, now, hitTime(one.signed_in_at)) } : row;
  });
}

/** Both dates hold together, so a phone's narrow line breaks before one and never inside it. */
function lineOf(one: SignIn, now: number, signedIn: string): string {
  const whole = (when: string) => when.replace(/ /g, "\u00a0");
  return `Last used ${whole(setWhen(one.last_used_at, now))}, signed in ${whole(signedIn)}`;
}
