/**
 * The window buttons Linger draws beside its close button (#386). Every
 * Linger window is frameless and draws its own title bar
 * (docs/design/architecture.md, Title bars), so the desktop draws no buttons
 * on it. On Windows every window has a minimize button, and Linger draws one.
 * Elsewhere it doesn't: a tiling Linux desktop has no minimizing, so the
 * button would do nothing, and the rest of Linux keeps its keyboard
 * shortcuts. A Mac is the exception the other way (#1060): macOS draws its
 * own red, yellow and green buttons over the bar (`framed` in
 * src-tauri/src/window.rs), so Linger draws none of its own there.
 */
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

/** The Windows app, whose engine, WebView2, names Windows in its user agent. */
export function drawsMinimize(userAgent: string, desktop: boolean): boolean {
  return desktop && /\bWindows\b/.test(userAgent);
}

/**
 * The Mac app, whose windows have Apple's three buttons in their top-left
 * corner (#1060): its engine names the Mac in its user agent. An iPad says
 * Macintosh too, and is a phone (`core/phone.ts`).
 */
export function macButtons(userAgent: string, desktop: boolean, phone: boolean): boolean {
  return desktop && !phone && /\bMacintosh\b/.test(userAgent);
}

/** Minimizes this window. The same function every time, so a title bar handed it isn't drawn again for it. */
function minimize(): void {
  void getCurrentWindow().minimize();
}

/** Minimizes this window, where Linger draws the button, and nothing anywhere else. */
export function minimizer(): (() => void) | undefined {
  return drawsMinimize(navigator.userAgent, isTauri()) ? minimize : undefined;
}
