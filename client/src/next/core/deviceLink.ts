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

/**
 * The code each server's block is showing, for as long as this page is open.
 * Kept here, since a section of Settings starts afresh each time it's chosen:
 * somebody who makes a code and looks at another section while their phone
 * gets the app comes back to the code the phone has just used.
 */
const showing = new Map<string, DeviceLink>();

export function codeShowing(server: string, now: number): DeviceLink | null {
  const link = showing.get(server);
  return link !== undefined && link.expires_at > now ? link : null;
}

export function showCode(server: string, link: DeviceLink | null): void {
  if (link === null) showing.delete(server);
  else showing.set(server, link);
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
