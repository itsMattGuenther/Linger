/**
 * Where you're signed in, for the fixtures of Settings (#1085): the device
 * you're on, then a phone, two Windows computers, and one whose app is too old
 * to say what it's on.
 */
import type { DeviceKind } from "../../../src/generated/DeviceKind";
import type { SignIn } from "../../../src/generated/SignIn";

const DAY = 86_400_000;

export function signInsOn(device: DeviceKind, now: number): SignIn[] {
  return [
    { id: "s-here", device, signed_in_at: now - 74 * DAY, last_used_at: now, this_one: true },
    { id: "s-phone", device: device === "iphone" ? "android" : "iphone", signed_in_at: now - 74 * DAY, last_used_at: now - DAY, this_one: false },
    { id: "s-desk", device: "windows", signed_in_at: now - 40 * DAY, last_used_at: now - 2 * DAY, this_one: false },
    { id: "s-attic", device: "windows", signed_in_at: now - 70 * DAY, last_used_at: now - 25 * DAY, this_one: false },
    { id: "s-old", device: null, signed_in_at: now - 28 * DAY, last_used_at: now - 27 * DAY, this_one: false },
  ];
}
