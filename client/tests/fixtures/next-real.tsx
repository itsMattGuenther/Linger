/**
 * The real list window (`src/next/app/list/ListWindow.tsx`) on a real Linger
 * server, for `tests/browser/next-boards.spec.ts` (#990). Only the desktop
 * shell is faked, as `next-list-window.tsx` fakes it: what the server says,
 * keeps and refuses is the server's own.
 *
 * - The server's address is this page's own origin. The spec hands every
 *   request under `/api/v1` to the real server (`page.route`), so the page
 *   never asks another origin, and the server's fixed list of origins it
 *   answers stays as it is.
 * - The gateway: `gateway_connect` opens a WebSocket to the real server on
 *   `?ws=<port>`, says `identify` as the Rust shell does (`boards: true`;
 *   `?old` leaves it out, as an app from before boards does), keeps the
 *   heartbeat, and hands every frame over as `gateway:frame`, as the shell
 *   does (`src-tauri/src/gateway.rs`). It doesn't resume: a dropped
 *   connection stays dropped, and the spec would see it.
 * - The keyring: `?refresh=<token>` is the sign-in saved before the page
 *   started. Every one the window saves after that is kept in
 *   sessionStorage, so the page loaded again is Linger started again,
 *   signed in.
 *
 * - The phone (`?shell=phone`, #992): Android's Back as the shell's app
 *   plugin hands it over (`window.real.back()`), and a tapped notification
 *   as `push_opened` answers it (#830): `?tap=<room>,<message>` is one
 *   tapped before Linger started, and `window.real.tap` one tapped while
 *   it's open, which Android says with `linger:push-opened`. `?holdready`
 *   keeps the server's `ready`, and every frame after it, from the page
 *   until `window.real.ready()`: a phone signed in, not yet connected.
 *
 * The window's size is faked as `next-list-window.tsx` fakes it; the page is
 * the size a spec gives it. What the window asked the shell for is written
 * to `body[data-did]`, `|`-separated: `connect`, `ready`, `send`, `frame
 * <op>` and `next_open_conversation:<its arguments>` lines.
 */
import { invoke } from "@tauri-apps/api/core";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ListWindow } from "../../src/next/app/list/ListWindow";
import { loadTextSize, onAppearance } from "../../src/next/core/appearance";
import { followTextSize } from "../../src/next/core/phone";
import { followThemeInShell } from "../../src/next/core/theme";
import "../../src/next/styles/app.css";

const query = new URLSearchParams(location.search);
const SERVER = location.origin;
const WS = `ws://127.0.0.1:${query.get("ws") ?? "0"}/api/v1/gateway`;
const KEPT = "linger.real.refresh";

function note(what: string) {
  const held = document.body.dataset.did;
  document.body.dataset.did = held ? `${held}|${what}` : what;
}

// The window's box on the screen, as next-list-window.tsx has it: unfolding
// asks the shell to grow it, and the page is whatever size the spec gave it.
const box = { x: 100, y: 40, width: 340, height: 820 };
Object.defineProperty(window.screen, "availLeft", { configurable: true, get: () => 0 });
Object.defineProperty(window.screen, "availWidth", { configurable: true, get: () => 1920 });
Object.defineProperty(window.screen, "availHeight", { configurable: true, get: () => 1040 });
Object.defineProperty(window, "screenX", { configurable: true, get: () => box.x });
Object.defineProperty(window, "outerWidth", { configurable: true, get: () => box.width });

const listeners = new Map<string, number[]>();
interface Internals {
  runCallback: (id: number, data: unknown) => void;
}
const deliver = (event: string, payload: unknown) => {
  const internals = (window as unknown as { __TAURI_INTERNALS__: Internals }).__TAURI_INTERNALS__;
  for (const id of listeners.get(event) ?? []) internals.runCallback(id, { event, id, payload });
};

/** One connection to the real gateway, as the shell holds one per server. */
interface Line {
  socket: WebSocket;
  seq: number;
  beat: number | null;
}
const lines = new Map<string, Line>();
/** With `?holdready`, frames from `ready` on, waiting for `window.real.ready()`. */
let heldFrames: (() => void)[] | null = query.has("holdready") ? [] : null;

function hangUp(server: string) {
  const line = lines.get(server);
  if (!line) return;
  lines.delete(server);
  if (line.beat !== null) window.clearInterval(line.beat);
  line.socket.close();
}

function connect(server: string, token: string) {
  // React's development mode connects twice: the first line is let go of.
  hangUp(server);
  note(`connect ${server}`);
  const socket = new WebSocket(WS);
  const line: Line = { socket, seq: 0, beat: null };
  lines.set(server, line);
  const mine = () => lines.get(server) === line;
  deliver("gateway:status", { server, status: { kind: "connecting" } });
  socket.addEventListener("message", (event) => {
    if (!mine() || typeof event.data !== "string") return;
    const frame = JSON.parse(event.data) as { op: string; s?: number; d?: { heartbeat_interval_ms?: number } };
    if (frame.op === "hello") {
      deliver("gateway:status", { server, status: { kind: "identifying" } });
      socket.send(JSON.stringify({ op: "identify", d: { token, client: "linger-desktop/test", ...(query.has("old") ? {} : { boards: true }) } }));
      const every = frame.d?.heartbeat_interval_ms ?? 30_000;
      line.beat = window.setInterval(() => socket.send(JSON.stringify({ op: "heartbeat", d: { s: line.seq } })), every / 2);
      return;
    }
    if (frame.op === "heartbeat_ack") return;
    if (typeof frame.s === "number") line.seq = frame.s;
    const hand = () => {
      // Held, then let go after this line was hung up: the page never hears it.
      if (!mine()) return;
      if (frame.op === "ready") deliver("gateway:status", { server, status: { kind: "ready", latency_ms: 5 } });
      deliver("gateway:frame", { server, frame });
      if (frame.op === "ready") note(`ready ${server}`);
      else note(`frame ${frame.op}`);
    };
    if (heldFrames) heldFrames.push(hand);
    else hand();
  });
  socket.addEventListener("close", (event) => {
    if (!mine()) return;
    note(`closed ${event.code}`);
    deliver("gateway:status", { server, status: { kind: "waiting", retry_in_ms: 60_000, reason: "the test's connection closed" } });
  });
}

function logical(value: unknown): { width: number; height: number } | null {
  if (typeof value !== "object" || value === null) return null;
  const wrapped: unknown = Reflect.get(value, "size") ?? value;
  if (typeof wrapped !== "object" || wrapped === null) return null;
  const inner: unknown = Reflect.get(wrapped, "Logical") ?? Reflect.get(wrapped, "Physical") ?? wrapped;
  if (typeof inner !== "object" || inner === null) return null;
  const width: unknown = Reflect.get(inner, "width");
  const height: unknown = Reflect.get(inner, "height");
  return typeof width === "number" && typeof height === "number" ? { width, height } : null;
}

/** Android's Back, as the shell's app plugin hands it to the page (`onBackButtonPress`): the channel listening, and how many it has been sent. */
let backListener: { id: number; sent: number } | null = null;
/** The conversation a tapped notification is about, until the page asks (`push_opened`): `?tap` is one that started Linger. */
const tappedFirst = query.get("tap")?.split(",") ?? [];
let tapped: { server: string; room: string; message: string | null } | null =
  tappedFirst[0] ? { server: SERVER, room: tappedFirst[0], message: tappedFirst[1] ?? null } : null;

declare global {
  interface Window {
    /** What a spec does as the phone would (#992). */
    real?: {
      /** Android's Back: false when nothing in the page listens for it. */
      back: () => boolean;
      /** A notification tapped while Linger is open, about `room` at `message`. */
      tap: (room: string, message: string | null) => void;
      /** With `?holdready`, the server's `ready` and what came after it reach the page. */
      ready: () => void;
    };
  }
}
window.real = {
  back: () => {
    if (backListener === null) return false;
    const internals = (window as unknown as { __TAURI_INTERNALS__: Internals }).__TAURI_INTERNALS__;
    internals.runCallback(backListener.id, { index: backListener.sent, message: null });
    backListener.sent += 1;
    return true;
  },
  tap: (room, message) => {
    tapped = { server: SERVER, room, message };
    window.dispatchEvent(new Event("linger:push-opened"));
  },
  ready: () => {
    const waiting = heldFrames ?? [];
    heldFrames = null;
    for (const hand of waiting) hand();
  },
};

(window as unknown as { isTauri: boolean }).isTauri = true;
mockWindows("main");
mockIPC((cmd, args) => {
  const a = (args ?? {}) as Record<string, unknown>;
  switch (cmd) {
    case "plugin:event|listen": {
      const event = String(a.event);
      listeners.set(event, [...(listeners.get(event) ?? []), Number(a.handler)]);
      return Number(a.handler);
    }
    case "plugin:event|unlisten":
      listeners.set(
        String(a.event),
        (listeners.get(String(a.event)) ?? []).filter((id) => id !== Number(a.eventId)),
      );
      return null;
    case "plugin:event|emit":
      deliver(String(a.event), a.payload);
      return null;
    case "plugin:event|emit_to": {
      const target = (a.target as { label?: string }).label;
      if (target === "main") deliver(String(a.event), a.payload);
      return null;
    }
    case "sessions_load": {
      const kept = sessionStorage.getItem(KEPT) ?? query.get("refresh");
      return kept ? { kind: "found", sessions: [{ base_url: SERVER, refresh_token: kept }] } : { kind: "empty" };
    }
    case "session_save": {
      const session = a.session as { refresh_token?: string };
      if (session.refresh_token) sessionStorage.setItem(KEPT, session.refresh_token);
      return { kind: "done" };
    }
    case "session_forget":
      sessionStorage.removeItem(KEPT);
      return { kind: "done" };
    case "gateway_connect":
      connect(String(a.baseUrl), String(a.token));
      return null;
    case "gateway_disconnect":
      hangUp(String(a.baseUrl));
      return null;
    case "gateway_send": {
      const line = lines.get(String(a.baseUrl));
      if (!line || line.socket.readyState !== WebSocket.OPEN) return false;
      note(`send ${JSON.stringify(a.frame)}`);
      line.socket.send(JSON.stringify(a.frame));
      return true;
    }
    case "plugin:app|register_listener":
      if (a.event === "back-button") backListener = { id: Number((a.handler as { id?: unknown }).id), sent: 0 };
      return null;
    case "plugin:app|remove_listener":
      if (a.event === "back-button" && backListener?.id === Number(a.channelId)) backListener = null;
      return null;
    case "push_opened": {
      // Once: asking again answers nothing until another is tapped (src-tauri/src/phone_push.rs).
      const target = tapped;
      tapped = null;
      return target;
    }
    case "next_open_conversation":
      // A window of its own: what the list asked the shell to open.
      note(`next_open_conversation:${JSON.stringify(a)}`);
      return null;
    case "plugin:window|is_visible":
      return true;
    case "plugin:window|is_maximized":
      return false;
    case "plugin:window|scale_factor":
      return 1;
    case "plugin:window|inner_size":
    case "plugin:window|outer_size":
      return { width: box.width, height: box.height };
    case "plugin:window|outer_position":
      return { x: box.x, y: box.y };
    case "plugin:window|set_size": {
      const size = logical(a.value);
      if (size) {
        box.width = size.width;
        box.height = size.height;
      }
      return null;
    }
    default:
      return null;
  }
});

followThemeInShell(onAppearance, (command, args) => invoke(command, args));

// The phone marks its page the way main.tsx does, so its styles apply here
// too, and sizes its text the same way (#992, as next-list-window.tsx does).
if (query.get("shell") === "phone") {
  document.documentElement.dataset.shell = "phone";
  followTextSize(document, () => Promise.resolve(1), loadTextSize, onAppearance);
}

const root = document.getElementById("root");
if (!root) throw new Error("missing #root");
createRoot(root).render(
  <StrictMode>
    <ListWindow />
  </StrictMode>,
);
