/**
 * What this copy of Linger is running on, as it tells the server when it signs
 * in and each time it renews (PROTOCOL §2, "`device`", #1085), so a person can
 * tell their own sign-ins apart in Settings. One word, and the only thing about
 * a device a server is told: no name, no model.
 */
import { isTauri } from "@tauri-apps/api/core";
import type { DeviceKind } from "../generated/DeviceKind";

/**
 * Whether the engine is an iPhone's (WebKit on iOS), from its user agent,
 * which names the device; `touchPoints` is the engine's
 * `navigator.maxTouchPoints`. An iPad asking for a computer's page names a
 * Mac instead, and gives itself away by its touch screen, which no Mac has.
 * An iPhone has no Back of its own, so the page goes back with a swipe in
 * from the left edge itself (#697); Android's Back is the phone's, and a
 * swipe of the page's own there would go back twice.
 */
export function isIPhone(userAgent: string, touchPoints: number): boolean {
  return /\b(?:iPhone|iPad|iPod)\b/.test(userAgent) || (/\bMacintosh\b/.test(userAgent) && touchPoints > 1);
}

/**
 * The kind of device, from its web engine's user agent. Android's engine names
 * Linux too, so it's asked about first. An iPad runs the iPhone's app and says
 * so: there's no iPad version of Linger.
 */
export function deviceKind(userAgent: string, touchPoints: number): DeviceKind {
  if (isIPhone(userAgent, touchPoints)) return "iphone";
  if (/\bAndroid\b/.test(userAgent)) return "android";
  if (/\bWindows\b/.test(userAgent)) return "windows";
  if (/\bMacintosh\b/.test(userAgent)) return "mac";
  if (/\bLinux\b/.test(userAgent)) return "linux";
  return "other";
}

/** The `device` field a sign-in carries, or nothing in a plain browser, where the app only runs for development and its tests. */
export function thisDeviceKind(): { device?: DeviceKind } {
  return isTauri() ? { device: deviceKind(navigator.userAgent, navigator.maxTouchPoints) } : {};
}
