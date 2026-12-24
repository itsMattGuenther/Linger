/**
 * The Buddy list client's entry point (M15, docs/design/architecture.md).
 * Every one of its windows loads `next.html`, which runs this; the window's
 * role comes from the URL. The list owns the sign-in, the connections and
 * the sounds, except a voice control's, which plays in the window where it
 * was pressed (#241).
 */
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/app.css";
import { followAppearance, loadTextSize, onAppearance } from "./core/appearance";
import { OWNER } from "./core/bus";
import { followInputMode } from "./core/inputMode";
import { followThemeInShell, renewTheme } from "./core/theme";
import { macButtons } from "./core/windowControls";
import { closeKeyboardOnTouch, followKeyboard, followTextSize, onIPhone, onPhone, typingIn } from "./core/phone";
import { refuseStrayDrops } from "../lib/drops";
import { voiceEndedAwayFrom } from "../lib/gateway";
import { hearShellDrops, takeDropsFromTheShell } from "../lib/shellDrops";
import { voiceInThePage } from "../lib/ipc";
import { askAboutLocalNetwork } from "../lib/localNetwork";
import { followMediaKeys } from "../lib/mediaKeys";
import { setNoNotifications } from "../lib/notify";
import { type DeviceSound, followDeviceSound, unlockAudioOnGesture } from "../lib/sound";
import { App } from "./app/App";
import { WindowBoundary } from "./app/Boundary";

// Plain names and interface size, the same in every window
// (core/appearance.ts).
followAppearance();

// The shell draws in the theme too (#965): a computer's windows before
// their pages draw, a phone's status and navigation bars. The list tells it,
// on a computer and a phone (core/theme.ts). It also keeps the saved theme's
// colors this version's, for the windows opened after it (#1102).
if (isTauri() && (onPhone() || getCurrentWindow().label === OWNER)) {
  renewTheme();
  followThemeInShell(onAppearance, invoke);
}

// The phone app's one window (SPEC §4.15, core/phone.ts): its styles keep
// clear of the phone's own bars and cutouts, and of the keyboard
// (styles/phone.css).
if (onPhone()) {
  document.documentElement.dataset.shell = "phone";
  // The page raises no notifications on a phone: the phone's own come from
  // its servers, once turned on (SPEC §4.15, #830, lib/push.ts).
  setNoNotifications(true);
  // Text, lines and rows grow with the phone's text size, and with the Text
  // size chosen in Settings on top of it (#690, styles/tokens.css).
  followTextSize(document, async () => (isTauri() ? Number(await invoke("phone_text_scale")) : 1), loadTextSize, onAppearance);
  // Chimes follow the phone's ringer: silent is silent, vibrate buzzes, and
  // both go out as notification sounds (src-tauri/src/phone_sound.rs).
  if (isTauri()) {
    // A server on the phone's own network, such as one at home: Android 17
    // asks the person before Linger may reach it, and only then (#842,
    // lib/localNetwork.ts, src-tauri/src/phone_network.rs).
    askAboutLocalNetwork((server, ask) => invoke("phone_local_network", { server, ask }), window);
    followDeviceSound(
      async (): Promise<DeviceSound> => {
        const mode: unknown = await invoke("phone_sound_mode");
        return mode === "vibrate" || mode === "silent" ? mode : "sound";
      },
      (pattern) => void invoke("phone_buzz", { pattern }).catch(() => undefined),
    );
  }
  if (window.visualViewport) followKeyboard(window.visualViewport, () => window.innerHeight, document.documentElement);
  // An iPhone's keyboard comes without iOS's bar over it, and its Done: a
  // finger dragging or tapping anywhere else puts it away (#881).
  if (onIPhone()) closeKeyboardOnTouch(document, () => typingIn(document));
  // Voice runs in the page on a phone, on the web engine's own WebRTC, with
  // the phone's echo cancelling (#429, lib/pageVoice.ts).
  voiceInThePage();
  // Voice that ended while iOS had let go of the window, and this page with
  // it: the shell left it and kept where, and the list says so (#851).
  if (isTauri()) voiceEndedAwayFrom(() => invoke("phone_voice_ended"));
}

// The Mac app's windows have Apple's red, yellow and green buttons over the
// title bar's left end (#1060, src-tauri/src/window.rs): the bar leaves room
// for them and draws no close button of its own (kit/TitleBar.css).
if (macButtons(navigator.userAgent, isTauri(), onPhone())) document.documentElement.dataset.shell = "mac";

// The focus ring is for the keyboard: it follows how you last used the
// window, not what WebKitGTK decides when the window comes back (#375).
followInputMode(document.documentElement, window);

// Outside the app a browser won't play a page's audio before a click, and
// live chimes arrive from the gateway rather than from one, so the first
// pointer or key in the window lets them (lib/sound.ts). The app's webview
// needs no click, so there it only stops listening (#531).
unlockAudioOnGesture(window);

// A file dropped anywhere but a drop zone is refused, not opened in place of
// the window (lib/drops.ts).
refuseStrayDrops(window);
// On Linux the shell takes a drop, since WebKitGTK hides its files from the
// page, and the message box it landed on asks for them (#673). Elsewhere the
// shell never sends one, and this hears nothing.
if (isTauri() && !onPhone()) takeDropsFromTheShell(window, hearShellDrops, (command, args) => invoke(command, args));

// The desktop's play and pause (media keys, MPRIS on Linux, the media
// controls on Windows) resume only what they paused, and never start a song
// you paused yourself (#353, lib/mediaKeys.ts).
followMediaKeys("mediaSession" in navigator ? navigator.mediaSession : undefined, document);

const root = document.getElementById("root");
if (!root) throw new Error("missing #root");
// A window that can't be drawn says so and offers Reload, rather than going
// blank; each pane inside has a boundary of its own first (#509).
createRoot(root).render(
  <StrictMode>
    <WindowBoundary>
      <App />
    </WindowBoundary>
  </StrictMode>,
);

// Tell the desktop shell this window is drawing (#169, src-tauri/src/graphics.rs,
// docs/design/lessons.md L-13). On Linux a launch may be trying WebKit's GPU
// path, which aborts on some machines before anything is drawn; hearing this
// is how the next launch knows this one got through. Without it every good
// launch looks like a crash and the fast path gets switched off. Two frames,
// because the first callback runs before the first paint.
if (isTauri()) {
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      void invoke("graphics_started").catch(() => undefined);
    }),
  );
}
