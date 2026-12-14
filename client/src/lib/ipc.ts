/**
 * The Tauri side of session storage.
 *
 * These types mirror `src-tauri/src/secrets.rs` by hand. That is allowed:
 * AGENTS rule 7 covers types crossing the *wire*, and none of these ever leave
 * the machine. A Rust test in that file pins the `kind` spellings so the two
 * halves can't drift silently.
 *
 * Since T-412 this is a list: one stored session per server, keyed by base URL.
 * Saving one replaces only that server's entry, and forgetting one leaves the
 * rest signed in.
 *
 * Running `pnpm dev` in a plain browser (no Tauri) is a supported way to work on
 * the UI, and it behaves exactly like a computer with no keyring: nothing is
 * remembered, and the app says so.
 */
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import type { ClientFrame } from "../generated/ClientFrame";
import type { IceServer } from "../generated/IceServer";
import type { RoomId } from "../generated/RoomId";
import type { ServerFrame } from "../generated/ServerFrame";
import type { VoiceControls } from "../generated/VoiceControls";
import { PageVoice, type PageVoiceEvent, type PageVoiceWorld } from "./pageVoice";
import { forgetPush } from "./push";

export interface StoredSession {
  /** Origin of the server, e.g. `https://linger.example`. No trailing slash. */
  base_url: string;
  refresh_token: string;
}

export type SessionsLoad =
  | { kind: "found"; sessions: StoredSession[] }
  | { kind: "empty" }
  | { kind: "unavailable"; reason: string };

export type SessionWrite = { kind: "done" } | { kind: "unavailable"; reason: string };

const NO_TAURI = "Browser preview: sign-ins aren't saved here.";

/** Every server we have a sign-in for, in the order they were added. */
export async function loadSessions(): Promise<SessionsLoad> {
  if (!isTauri()) return { kind: "unavailable", reason: NO_TAURI };
  const result: SessionsLoad = await invoke("sessions_load");
  return result;
}

/**
 * Set once the phone's store says the person is under 13 (#953,
 * `app/list/AgeGate.tsx`): from then on no sign-in is saved on this phone,
 * the share window's included (`useShareWindow.ts`). Whatever arrives anyway,
 * because it was under way when the answer came (a renewal, a sign-in typed
 * on a slow server, a share window's sign-in), is handed to `refused`, which
 * tells its server to forget it. Every sign-in this page saves comes here.
 */
let refusing: ((baseUrl: string, refreshToken: string) => void) | null = null;

export function refuseSignIns(refused: (baseUrl: string, refreshToken: string) => void): void {
  refusing = refused;
}

/** True, and the sign-in handed to `refused`, once sign-ins are refused; false before. */
export function refusedSignIn(baseUrl: string, refreshToken: string): boolean {
  if (refusing === null) return false;
  refusing(baseUrl, refreshToken);
  return true;
}

export async function saveSession(session: StoredSession): Promise<SessionWrite> {
  if (refusedSignIn(session.base_url, session.refresh_token)) return { kind: "unavailable", reason: "Linger is for people 13 and older." };
  if (!isTauri()) return { kind: "unavailable", reason: NO_TAURI };
  const result: SessionWrite = await invoke("session_save", { session });
  return result;
}

/** Sign out of one server. The others are untouched. */
export async function forgetSession(baseUrl: string): Promise<SessionWrite> {
  if (!isTauri()) return { kind: "unavailable", reason: NO_TAURI };
  const result: SessionWrite = await invoke("session_forget", { baseUrl });
  // Signed out: the server has forgotten this phone, so the phone forgets
  // its notification keys for that server too (#830). Nothing kept, nothing done.
  void forgetPush(baseUrl);
  return result;
}

// --- voice (SPEC §4.14, T-1402) --------------------------------------------
//
// On a computer, audio lives in the Tauri core, not in this page
// (ARCHITECTURE §2). So the frontend's whole part in voice is saying "join",
// saying "leave", and handing the core the two frames that are its business —
// the peer connections, the negotiation, the microphone and the speakers all
// happen on the other side of these three calls.
//
// The phone has no voice in its core: its web engine does it (#429,
// `pageVoice.ts`). There the same calls go to the page's own engine, which
// raises the same events, so nothing above this file knows the difference.

/** The phone's voice engine, once `voiceInThePage` has put it in place. */
let inPage: PageVoice | null = null;

/** Where the page's engine raises its events, beside the core's. */
const pageVoiceEvents = new EventTarget();

/**
 * Voice runs in this page from now on (the phone app, #429): every voice
 * call below goes to `pageVoice.ts` instead of the core. `world` is for the
 * tests; the app uses the browser's own.
 */
export function voiceInThePage(world?: PageVoiceWorld): PageVoice {
  if (inPage !== null) return inPage;
  const engine = new PageVoice(
    {
      send: (server: string, frame: ClientFrame) => invoke("gateway_send", { baseUrl: server, frame }),
      emit: (event, payload) => void pageVoiceEvents.dispatchEvent(new CustomEvent(event, { detail: payload })),
    },
    world,
  );
  inPage = engine;
  // The gateway resumed its session: in a call, the network under it
  // changed, and the call starts its connection afresh (#656). The core
  // tells its own engine; on the phone it tells the page.
  if (isTauri()) void listen<{ server: string }>("gateway:resumed", (event) => engine.gatewayResumed(event.payload.server));
  return engine;
}

/** Whether voice runs in this page: the phone app (#429). */
export function voiceIsInThePage(): boolean {
  return inPage !== null;
}

/**
 * Hear one of voice's events, from whichever engine raises it: the core's on
 * a computer, the page's on the phone.
 */
export async function listenVoice<T>(event: PageVoiceEvent, handler: (event: { payload: T }) => void): Promise<UnlistenFn> {
  const here = (raised: Event) => handler({ payload: (raised as CustomEvent<T>).detail });
  pageVoiceEvents.addEventListener(event, here);
  const core = await listen<T>(event, handler);
  return () => {
    pageVoiceEvents.removeEventListener(event, here);
    core();
  };
}

/**
 * Which microphone and speakers to use, by the names `voiceDevices` gave.
 * `null` is the system default. A name that is no longer present falls back
 * to the default on the core's side rather than failing the join.
 */
export interface VoiceDeviceChoice {
  input: string | null;
  output: string | null;
}

/**
 * Join voice in a room. `sessionId` is this connection's, from `ready`.
 *
 * Joining opens the microphone and speakers; on a machine with neither this
 * rejects with a sentence saying which, and nothing was joined.
 */
export async function voiceJoin(
  baseUrl: string,
  sessionId: string,
  roomId: RoomId,
  devices: VoiceDeviceChoice,
  ice: IceServer[],
): Promise<void> {
  if (inPage !== null) return inPage.join(baseUrl, sessionId, roomId, ice);
  if (!isTauri()) throw new Error("Voice only works in the desktop app.");
  await invoke("voice_join", {
    baseUrl,
    sessionId,
    roomId,
    input: devices.input,
    output: devices.output,
    ice,
  });
}

export async function voiceLeave(baseUrl: string): Promise<void> {
  if (inPage !== null) return inPage.leave(baseUrl);
  if (!isTauri()) return;
  await invoke("voice_leave", { baseUrl });
}

/** Mute and deafen: stop or resume sending the microphone, and tell the room. Yours alone (SPEC §4.14). */
export async function voiceControls(baseUrl: string, controls: VoiceControls): Promise<void> {
  if (inPage !== null) return inPage.setControls(baseUrl, controls);
  if (!isTauri()) return;
  await invoke("voice_controls", { baseUrl, controls });
}

/**
 * Push-to-talk's microphone: closed while its key is up, open while it's
 * held. Silence goes out just as with mute, but nothing is told to the room,
 * so not holding the key never shows as muted (#232).
 */
export async function voicePushToTalk(baseUrl: string, closed: boolean): Promise<void> {
  // The phone has no talk key: its microphone is open, and Mute closes it.
  if (inPage !== null || !isTauri()) return;
  await invoke("voice_push_to_talk", { baseUrl, closed });
}

/**
 * Devices picked in Settings during a call (#249): the call carries on
 * through them, without leaving. `null` is the system default, and only a
 * device that changed is reopened. Outside a call it changes nothing: the next
 * join opens what Settings saved.
 */
export async function voiceChooseDevices(devices: VoiceDeviceChoice): Promise<void> {
  // The phone picks its own: the earpiece, the speaker or a headset.
  if (inPage !== null || !isTauri()) return;
  await invoke("voice_choose_devices", { input: devices.input, output: devices.output });
}

/**
 * Which parts of the microphone's clean-up are on (#904, #906): levelling,
 * noise suppression and echo cancelling, for every microphone the desktop
 * app opens, a call's and a voice message's. It applies from the next
 * frame, so a switch changed in a call is heard in that call. The shell
 * starts with all of them on.
 */
export async function voiceCleanUp(cleanUp: { level: boolean; noise: boolean; echo: boolean }): Promise<void> {
  // A phone's web engine cleans its microphone itself (pageVoice.ts).
  if (inPage !== null || !isTauri()) return;
  await invoke("voice_clean_up", { cleanup: { level: cleanUp.level, noise: cleanUp.noise, echo: cleanUp.echo } });
}

// --- the talk key with another app in front (#500, src-tauri/src/talk_key) ---

/** What the shell says it heard: the talk key went `"down"` or `"up"`. To the list window only. */
export const TALK_KEY_EVENT = "next:talkkey";

/**
 * How far the talk key reaches on this computer (SPEC §4.14). Mirrors
 * `talk_key::Reach` by hand: it never leaves the computer, so it isn't a wire
 * type (AGENTS rule 7), and a Rust test pins the spellings.
 *
 * - `anywhere`: whatever app is in front (Windows, and a Mac that allows it).
 * - `permission`: whatever app is in front once the person allows Linger
 *   under macOS's Input Monitoring; until then, with a Linger window in front.
 * - `reopen`: macOS allows it, but said no earlier in this run, so a copy
 *   already running then may not hear the key until it's quit and reopened.
 * - `desktop`: once the desktop gives Linger's `shortcut` a key (Linux's
 *   global shortcuts portal); `hyprland` names the config the bind line goes
 *   in on Hyprland, and `bind` the chosen key's name in it.
 * - `window`: only with a Linger window in front, because a Mac has no code
 *   for this key (`mac`), the desktop has no global shortcuts for apps
 *   (`desktop`), or it can't name this copy, a development build
 *   (`installed`).
 */
export type TalkKeyReach =
  | { kind: "anywhere" }
  | { kind: "permission" }
  | { kind: "reopen" }
  | { kind: "desktop"; shortcut: string; hyprland: "lua" | "conf" | null; bind: string | null }
  | { kind: "window"; why: "mac" | "desktop" | "installed" };

/**
 * Watch for the talk key with any app in front, or stop (null). The list
 * window asks while you're in voice with push-to-talk on, and only then.
 */
export async function watchTalkKey(key: string | null): Promise<void> {
  if (inPage !== null || !isTauri()) return;
  await invoke("voice_talk_key", { key });
}

/** How far the talk key reaches here, with `key` named for a Hyprland bind. Null outside the desktop app. */
export async function talkKeyReach(key: string): Promise<TalkKeyReach | null> {
  if (!isTauri()) return null;
  const reach: TalkKeyReach = await invoke("voice_talk_key_reach", { key });
  return reach;
}

/** How loud one peer (a session id) plays for you: 1 is as sent, 2 is the ceiling. */
export async function voiceVolume(baseUrl: string, peer: string, volume: number): Promise<void> {
  if (inPage !== null) return inPage.setVolume(baseUrl, peer, volume);
  if (!isTauri()) return;
  await invoke("voice_volume", { baseUrl, peer, volume });
}

/** The sound devices on this machine, as the core sees them. */
export interface VoiceDeviceList {
  inputs: string[];
  outputs: string[];
  default_input: string | null;
  default_output: string | null;
}

/**
 * Enumerate the sound devices, for the picker in settings. Null outside the
 * desktop app, where there is no core to ask and no voice to pick for.
 */
export async function voiceDevices(): Promise<VoiceDeviceList | null> {
  if (inPage !== null || !isTauri()) return null;
  return invoke<VoiceDeviceList>("voice_devices");
}

/**
 * Hand the core a `voice.state`, `voice.signal` or `voice.offer` that arrived on the gateway.
 *
 * Routed through the frontend rather than straight from the gateway client,
 * for the same reason every other frame is: the store is the one place that
 * knows which server is which and what state it is in.
 */
export async function voiceFrame(baseUrl: string, frame: ServerFrame): Promise<void> {
  if (inPage !== null) {
    if (frame.op === "voice.offer") await inPage.offer(baseUrl, frame.d.sdp, frame.d.tracks, frame.d.bitrate ?? null);
    return;
  }
  if (!isTauri()) return;
  await invoke("voice_frame", { baseUrl, frame });
}
