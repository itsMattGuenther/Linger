/**
 * A server's codes that add another device (#1086), both halves of it, for the
 * fixtures of Settings and of signing in. A spec plays the device at the other
 * end: `window.device.asks("iphone", 47)` uses the code this one shows, and
 * `window.device.says({ state: "in" })` is a yes to this one's own ask.
 *
 * Codes this one types, by how they go: `used-used` somebody else used first,
 * `gone-gone` has run out, `qqqq-qqqq` meets a server from before there were
 * any, and any other works for the first ticket to ask with it.
 *
 * `?asked` has something use this one's code while the page was closed.
 */
import type { DeviceKind } from "../../../src/generated/DeviceKind";
import type { DeviceLink } from "../../../src/generated/DeviceLink";
import type { DeviceLinkState } from "../../../src/generated/DeviceLinkState";
import { json, refuse } from "./desktop";

export interface FakeDevice {
  /** Something used the code this one shows. */
  asks: (device: DeviceKind, number: number) => void;
  /** What became of the code this one shows. */
  became: (state: DeviceLinkState) => void;
  /** The answer to the code this one used. */
  says: (state: "waiting" | "refused" | "gone" | "in") => void;
  /** The server can't be reached about any of it, or can again. */
  lost: (lost: boolean) => void;
  /** This one's asks are held from now on, until it's called with false. */
  hold: (hold: boolean) => void;
  /** What comes of the reply to a yes, a no or a code being used, which the server has heard: held until it's one of the others. */
  replies: (how: "sent" | "held" | "lost") => void;
}

declare global {
  interface Window {
    device?: FakeDevice;
  }
}

const CODES = ["k7qfm2xd", "p4rtw8hn", "t9xbc3vm"];
/** A quarter of an hour from now, by a server whose clock is an hour slow: an app that compares it with its own has every code run out already. */
const runsOut = () => Date.now() - 60 * 60_000 + 15 * 60_000;

export interface DeviceLinks {
  make: () => DeviceLink;
  state: () => DeviceLinkState;
  stop: () => void;
  answer: (allow: boolean) => void;
  isLost: () => boolean;
  /** Waits while the reply is held, and then whether it got through. */
  replied: () => Promise<boolean>;
  /** The same over HTTP: null for a path that isn't about a code. `signedIn` answers a yes to this one. */
  routes: (method: string, path: string, body: Record<string, unknown>, signedIn?: () => Response) => Promise<Response> | null;
}

export function fakeDeviceLinks({ note, serverName, outdated = false }: { note: (what: string) => void; serverName: string; outdated?: boolean }): DeviceLinks {
  let made = 0;
  let mine: DeviceLinkState = new URLSearchParams(location.search).has("asked") ? { state: "asked", device: "iphone", number: 47 } : { state: "gone" };
  let theirs: "waiting" | "refused" | "gone" | "in" = "waiting";
  const used = new Map<unknown, unknown>([["usedused", "somebody else's"]]);
  let lost = false;
  let release: (() => void) | null = null;
  let held: Promise<void> | null = null;
  let reply: "sent" | "held" | "lost" = "sent";
  let replySettled = () => {};
  let replying = Promise.resolve();
  window.device = {
    asks: (device, number) => (mine = { state: "asked", device, number }),
    became: (state) => (mine = state),
    says: (state) => (theirs = state),
    lost: (now) => (lost = now),
    hold: (hold) => {
      release?.();
      release = null;
      held = hold ? new Promise((settle) => (release = settle)) : null;
    },
    replies: (how) => {
      reply = how;
      replySettled();
      if (how === "held") replying = new Promise((settle) => (replySettled = settle));
    },
  };
  const links = {
    make: () => {
      const code = CODES[made % CODES.length] ?? "";
      made += 1;
      mine = { state: "waiting" };
      return { code, expires_at: runsOut() };
    },
    state: () => mine,
    stop: () => void (mine = { state: "gone" }),
    answer: (allow: boolean) => void (mine = { state: allow ? "approved" : "gone" }),
    isLost: () => lost,
    replied: async () => {
      await replying;
      return reply !== "lost";
    },
  };
  const none = () => new Response(null, { status: 204 });
  const answered = async (method: string, path: string, body: Record<string, unknown>, signedIn?: () => Response): Promise<Response> => {
    if (outdated) return refuse(404, "NOT_FOUND", "There's nothing here.");
    if (lost) throw new TypeError("Failed to fetch");
    if (path === "/me/device-link") {
      if (method === "GET") return json(links.state());
      note(method === "POST" ? "make-code" : "stop-code");
      if (method === "POST") return json(links.make());
      links.stop();
      return none();
    }
    if (path === "/auth/device-link/answer") {
      note(`let-in:${String(body.code)}:${String(body.allow)}`);
      links.answer(body.allow === true);
      if (!(await links.replied())) throw new TypeError("Failed to fetch");
      return none();
    }
    if (path === "/auth/device-link/claim") {
      note(`claim:${String(body.code)}`);
      if (body.code === "qqqqqqqq") return refuse(404, "NOT_FOUND", "There's nothing here.");
      if ((used.get(body.code) ?? body.ticket) !== body.ticket) return refuse(409, "DEVICE_LINK_USED", "That code has been used.");
      if (body.code === "gonegone") return refuse(422, "DEVICE_LINK_INVALID", "That code doesn't work any more.");
      used.set(body.code, body.ticket);
      if (!(await links.replied())) throw new TypeError("Failed to fetch");
      return json({ number: 47, server_name: serverName, username: "matt", expires_at: runsOut() });
    }
    note("wait");
    const said = [...used.values()].includes(body.ticket) ? theirs : "gone";
    if (held) await held;
    if (said !== "in" || !signedIn) return json({ state: said });
    return json({ state: "in", auth: await signedIn().json() });
  };
  return {
    ...links,
    routes: (method, path, body, signedIn) =>
      path === "/me/device-link" || path.startsWith("/auth/device-link/") ? answered(method, path, body, signedIn) : null,
  };
}
