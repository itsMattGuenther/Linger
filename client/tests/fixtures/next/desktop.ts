/**
 * A fake desktop for the new client's real viewer windows (the chat window,
 * Settings): the desktop shell, the list window (the owner) and the server,
 * all in the page, so a Playwright spec can drive the real wiring.
 *
 * - The shell: Tauri's own mocks (`@tauri-apps/api/mocks`), with events
 *   routed here. Events sent to `main` reach the fake owner.
 * - The owner: answers the snapshot and token questions from `ownerState`,
 *   and anything in `asks`; writes down every intent.
 * - The server: `fetch` answers from the evening's messages, plus `routes`.
 *
 * Everything a window asked for is written to `body[data-did]`,
 * `|`-separated, for the spec to read back.
 */
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import type { LinkPreview } from "../../../src/generated/LinkPreview";
import type { Message } from "../../../src/generated/Message";
import type { ServerFrame } from "../../../src/generated/ServerFrame";
import type { GatewayState } from "../../../src/lib/gateway";
import { SERVER, messages, people, previews } from "./evening";

export interface DesktopOptions {
  /** This window's label, as the shell would give it. */
  label: string;
  /** What the owner shares in its snapshot, for the main server. */
  ownerState: GatewayState;
  /** More servers the owner is signed in to, by address, and what it shares of each. */
  others?: Record<string, GatewayState>;
  /** Saved servers the owner hasn't reached yet, by address (#1040). */
  waiting?: string[];
  /** Each server's name and color, for `GET /server`, and whether it carries voice (left out: an older server, which doesn't say). */
  infos?: Record<string, { name: string; accent: string | null; voice?: boolean; screens?: boolean }>;
  query: URLSearchParams;
  /**
   * Questions the owner answers beyond the snapshot and tokens, by event. An
   * answer may take a while (a promise); one that throws or rejects is
   * refused with its message, as the real owner's `answer` does (core/bus.ts).
   */
  asks?: Record<string, (question: Record<string, unknown>) => unknown>;
  /** Server routes tried before the shared ones; null to fall through. */
  routes?: (method: string, path: string, url: URL, body: Record<string, unknown>) => Response | Promise<Response> | null;
  /** What the owner does on an intent, by kind, besides it being written down. */
  intents?: Record<string, () => void>;
  /** Events the shell takes a moment to start listening for, as it can (#1097). */
  slowToListen?: string[];
  /** Shell commands beyond events, gateway sends and window closing. */
  commands?: Record<string, (args: Record<string, unknown>) => unknown>;
}

/** A gateway frame before it's numbered: `s` left out of whichever kind it is. */
export type Unnumbered = ServerFrame extends infer Frame ? (Frame extends { op: string } ? Omit<Frame, "s"> & { s?: number } : never) : never;

export interface Desktop {
  note: (what: string) => void;
  /** Run this page's listeners for an event, as the shell would deliver it. */
  deliver: (event: string, payload: unknown) => void;
  /** A gateway frame, numbered after the owner's snapshot. */
  frame: (frame: Unnumbered) => void;
  /** A new message on the server, not yet announced; `extra` sets anything else on it (files, reactions). */
  newMessage: (room: string, author: string, body: string, extra?: Partial<Message>) => Message;
  /** `count` older messages at the start of a room's history, oldest first, for paging. */
  older: (room: string, count: number) => void;
  /** What the server holds for a room, newest last. */
  held: (room: string) => Message[];
  /** An owner that wasn't answering (`?noowner`) answers from now on. */
  wake: () => void;
  /** The list window signs in to another server, and says so. */
  signIn: (server: string, state: GatewayState) => void;
  /** With `?holdpreviews`: the server answers the link cards it was asked for, from now on. */
  releasePreviews: () => void;
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

export function refuse(status: number, code: string, message: string, retryAfterMs: number | null = null): Response {
  return json({ error: { code, message, retry_after_ms: retryAfterMs } }, status);
}

/**
 * The evening keeps its photo inline, as a `data:` address, and a window
 * rightly treats only web addresses as whole (lib/url.ts). So this server
 * hands out an address on itself, which a spec serves (`page.route`).
 */
export const PHOTO_PATH = "/media/speakers.svg";

/**
 * A message as this server hands it out: the evening's photo at `PHOTO_PATH`,
 * and its smaller copy (#382) there too, as a real server's is for a picture
 * under 960 px (PROTOCOL §6). Left inline, the copy got the server's address
 * put in front of it, so the picture never loaded (#643).
 */
export function served(message: Message): Message {
  return {
    ...message,
    attachments: message.attachments.map((file) => (file.url.startsWith("data:") ? { ...file, url: PHOTO_PATH, display_url: PHOTO_PATH } : file)),
  };
}

export function fakeDesktop({ label, ownerState, others = {}, waiting = [], infos = {}, query, asks = {}, intents = {}, slowToListen = [], routes, commands = {} }: DesktopOptions): Desktop {
  const did: string[] = [];
  const note = (what: string) => {
    did.push(what);
    document.body.dataset.did = did.join("|");
  };

  // --- the shell ---------------------------------------------------------
  const listeners = new Map<string, number[]>();
  interface Internals {
    runCallback: (id: number, data: unknown) => void;
  }
  const deliver = (event: string, payload: unknown) => {
    const internals = (window as unknown as { __TAURI_INTERNALS__: Internals }).__TAURI_INTERNALS__;
    for (const id of listeners.get(event) ?? []) internals.runCallback(id, { event, id, payload });
  };

  (window as unknown as { isTauri: boolean }).isTauri = true;
  mockWindows(label, "main");
  mockIPC((cmd, args) => {
    const a = (args ?? {}) as Record<string, unknown>;
    switch (cmd) {
      case "plugin:event|listen": {
        const event = String(a.event);
        const handler = Number(a.handler);
        const listen = () => {
          listeners.set(event, [...(listeners.get(event) ?? []), handler]);
          return handler;
        };
        if (!slowToListen.includes(event)) return listen();
        return new Promise((done) => window.setTimeout(() => done(listen()), 300));
      }
      case "plugin:event|unlisten": {
        const event = String(a.event);
        listeners.set(
          event,
          (listeners.get(event) ?? []).filter((id) => id !== Number(a.eventId)),
        );
        return null;
      }
      case "plugin:event|emit":
        deliver(String(a.event), a.payload);
        ownerHears(String(a.event), a.payload);
        return null;
      case "plugin:event|emit_to": {
        const target = a.target as { label?: string };
        if (target.label === "main") ownerHears(String(a.event), a.payload);
        else deliver(String(a.event), a.payload);
        return null;
      }
      case "gateway_send":
        note(`gateway:${JSON.stringify(a.frame)}`);
        return true;
      case "plugin:window|close":
        note("window:close");
        return null;
      case "plugin:window|minimize":
        note("window:minimize");
        return null;
      default: {
        const command = commands[cmd];
        return command ? command(a) : null;
      }
    }
  });

  // --- the owner ---------------------------------------------------------
  const EPOCH = "s-evening";
  let seq = 100;
  const shared: Record<string, GatewayState> = {
    [SERVER]: { ...ownerState, sessionId: EPOCH },
    ...Object.fromEntries(Object.entries(others).map(([server, state]) => [server, { ...state, sessionId: `${EPOCH}-${new URL(server).hostname}` }])),
  };
  let tokens = 1;
  let asleep = query.has("noowner");

  function ownerHears(event: string, payload: unknown): void {
    const question = payload as { v: number; id: string; from: string } & Record<string, unknown>;
    const reply = (answer: unknown) =>
      window.setTimeout(() => deliver(`${event}:answer`, { v: 1, id: question.id, from: "main", answer }), 5);
    const refuse = (problem: string) =>
      window.setTimeout(() => deliver(`${event}:answer`, { v: 1, id: question.id, from: "main", problem }), 5);
    switch (event) {
      case "next:snapshot":
        if (asleep) return;
        reply({
          servers: Object.entries(shared).map(([server, state]) => ({
            server,
            state,
            position: { epoch: state.sessionId, seq: server === SERVER ? seq : 1 },
            lent: { token: `token-${tokens}`, expiresAt: Date.now() + 3_600_000 },
          })),
          waiting: { owner: "main", n: 0, servers: waiting },
        });
        return;
      case "next:token":
        tokens += 1;
        note(`token:${String(question.stale)}`);
        reply({ token: `token-${tokens}`, expiresAt: Date.now() + 3_600_000 });
        return;
      case "next:intent": {
        const { v: _v, id: _id, from: _from, ...intent } = question;
        note(`intent:${JSON.stringify(intent)}`);
        intents[String(intent.kind)]?.();
        return;
      }
      default: {
        const answer = asks[event];
        if (!answer) return;
        const { v: _v, id: _id, from: _from, ...asked } = question;
        note(`ask:${event}:${JSON.stringify(asked)}`);
        // Written down once the answer has reached the window, so a test can
        // wait for what the answer causes (a sound played, or not) rather
        // than for something drawn a moment before it.
        const answered = (sent: unknown) =>
          window.setTimeout(() => {
            deliver(`${event}:answer`, { v: 1, id: question.id, from: "main", answer: sent });
            note(`answered:${event}`);
          }, 5);
        void Promise.resolve()
          .then(() => answer(asked))
          .then(answered, (error: unknown) => refuse(error instanceof Error && error.message !== "" ? error.message : "something went wrong"));
      }
    }
  }

  // --- the server --------------------------------------------------------
  const store: Record<string, Message[]> = Object.fromEntries(
    Object.entries(structuredClone(messages)).map(([room, list]) => [room, list.map(served)]),
  );
  let serial = 900_000;
  const newMessage = (room: string, author: string, body: string, extra: Partial<Message> = {}): Message => {
    serial += 1;
    const message: Message = {
      id: `m${String(serial).padStart(6, "0")}`,
      room_id: room,
      author_id: author,
      body,
      reply_to: null,
      attachments: [],
      reactions: [],
      pinned_at: null,
      edited_at: null,
      deleted_at: null,
      created_at: Date.now(),
      ...extra,
    };
    store[room] = [...(store[room] ?? []), message];
    return message;
  };
  // Older than the evening: ids that sort before `m…`, an hour apart, back from the evening's first.
  const older = (room: string, count: number): void => {
    const held = store[room] ?? [];
    const first = held[0]?.created_at ?? Date.now();
    const made: Message[] = Array.from({ length: count }, (_, index) => ({
      id: `l${String(index + 1).padStart(7, "0")}`,
      room_id: room,
      author_id: index % 2 === 0 ? people.eli.id : people.jules.id,
      body: `older message ${index + 1}`,
      reply_to: null,
      attachments: [],
      reactions: [],
      pinned_at: null,
      edited_at: null,
      deleted_at: null,
      created_at: first - (count - index) * 60_000,
    }));
    store[room] = [...made, ...held];
  };

  const page = (room: string, params: URLSearchParams): Message[] => {
    const all = store[room] ?? [];
    const limit = Number(params.get("limit") ?? "100");
    const around = params.get("around");
    const before = params.get("before");
    if (around !== null) {
      const older = all.filter((message) => message.id <= around).slice(-Math.ceil(limit / 2));
      const newer = all.filter((message) => message.id > around).slice(0, Math.floor(limit / 2));
      return [...older, ...newer];
    }
    const upTo = before === null ? all : all.filter((message) => message.id < before);
    return upTo.slice(-limit);
  };

  // `?holdpreviews`: the server sits on link cards until `releasePreviews`, so
  // a spec can land one when it chooses (#625).
  let releasePreviews = () => {};
  const previewsHeld = query.has("holdpreviews")
    ? new Promise<void>((release) => {
        releasePreviews = release;
      })
    : null;

  const realFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (!(url.origin in shared) || !url.pathname.startsWith("/api/v1")) return realFetch(input, init);
    const path = url.pathname.slice("/api/v1".length);
    const method = init?.method ?? "GET";
    const auth = new Headers(init?.headers).get("Authorization") ?? "";
    // The main server's requests are written by path alone; another server's with its address.
    const where = url.origin === SERVER ? "" : url.origin;
    note(`${method} ${where}${path}${url.search}${auth ? ` as ${auth.replace("Bearer ", "")}` : ""}`);
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    // `?netms=N`: every answer takes N ms, as over a real network (#760).
    await new Promise((settle) => window.setTimeout(settle, Number(query.get("netms") ?? "20")));
    if (query.has("expired") && auth === "Bearer token-1") return refuse(401, "UNAUTHENTICATED", "Your sign-in ran out.");

    const own = routes?.(method, path, url, body);
    if (own) return own;
    const info = infos[url.origin];
    if (path === "/server" && method === "GET" && info) {
      return json({
        name: info.name,
        accent_key: info.accent,
        icon_key: null,
        member_count: 7,
        created_at: 0,
        ...(info.voice === undefined ? {} : { voice: info.voice }),
        ...(info.screens === undefined ? {} : { screens: info.screens }),
      });
    }
    if (url.origin !== SERVER) return json(url.pathname.endsWith("/messages") ? [] : {});

    const messagesOf = /^\/rooms\/([^/]+)\/messages$/.exec(path);
    if (messagesOf && method === "GET") return json(page(decodeURIComponent(messagesOf[1] ?? ""), url.searchParams));
    if (messagesOf && method === "POST") {
      if (query.has("fail")) return refuse(503, "UNAVAILABLE", "The server is busy. Try again in a moment.");
      // `?sendms=N`: a send takes N ms longer to come back, as it does over a
      // real network, while the sent message is drawn waiting (#750).
      await new Promise((settle) => window.setTimeout(settle, Number(query.get("sendms") ?? "0")));
      const message = newMessage(decodeURIComponent(messagesOf[1] ?? ""), people.matt.id, String(body.body ?? ""));
      return json(message, 201);
    }
    const one = /^\/messages\/([^/]+)$/.exec(path);
    if (one && method === "PATCH") {
      const id = decodeURIComponent(one[1] ?? "");
      for (const list of Object.values(store)) {
        const at = list.findIndex((message) => message.id === id);
        const found = list[at];
        if (found) {
          const edited = { ...found, body: String(body.body ?? ""), edited_at: Date.now() };
          list[at] = edited;
          return json(edited);
        }
      }
      return refuse(404, "NOT_FOUND", "That message is gone.");
    }
    if (one && method === "DELETE") return new Response(null, { status: 204 });
    const pinOf = /^\/messages\/([^/]+)\/pin$/.exec(path);
    if (pinOf && (method === "POST" || method === "DELETE")) {
      const id = decodeURIComponent(pinOf[1] ?? "");
      for (const list of Object.values(store)) {
        const at = list.findIndex((message) => message.id === id);
        const found = list[at];
        if (found) {
          const changed = { ...found, pinned_at: method === "POST" ? Date.now() : null };
          list[at] = changed;
          return json(changed);
        }
      }
      return refuse(404, "NOT_FOUND", "That message is gone.");
    }
    // A reaction (#485): left or taken back, as the server keeps it.
    const reactOf = /^\/messages\/([^/]+)\/reactions\/([^/]+)$/.exec(path);
    if (reactOf && (method === "PUT" || method === "DELETE")) {
      const id = decodeURIComponent(reactOf[1] ?? "");
      const key = decodeURIComponent(reactOf[2] ?? "");
      for (const list of Object.values(store)) {
        const at = list.findIndex((message) => message.id === id);
        const found = list[at];
        if (found) {
          const held = found.reactions.find((group) => group.key === key);
          const others = (held?.user_ids ?? []).filter((one) => one !== people.matt.id);
          const user_ids = method === "PUT" ? [...others, people.matt.id] : others;
          const rest = found.reactions.filter((group) => group.key !== key);
          list[at] = { ...found, reactions: user_ids.length === 0 ? rest : [...rest, { key, count: user_ids.length, user_ids }] };
          return new Response(null, { status: 204 });
        }
      }
      return refuse(404, "NOT_FOUND", "That message is gone.");
    }
    if (path === "/dms" && method === "POST") {
      // The DM you already have with exactly these people, or a new one.
      const wanted = [people.matt.id, ...(Array.isArray(body.user_ids) ? body.user_ids.map(String) : [])].sort();
      const held = ownerState.dms.find((dm) => [...(dm.member_ids ?? [])].sort().join() === wanted.join());
      return json(
        held ?? { id: `d-${wanted.filter((id) => id !== people.matt.id).join("-")}`, slug: "", name: "", topic: null, kind: "dm", member_ids: wanted, position: 0, archived_at: null, last_message_id: null },
        held ? 200 : 201,
      );
    }
    // Leaving a group DM (#565): the server takes you out, and tells every
    // window you have that it's gone, as `dm.remove`.
    const leaveOf = /^\/dms\/([^/]+)\/leave$/.exec(path);
    if (leaveOf && method === "POST") {
      const id = decodeURIComponent(leaveOf[1] ?? "");
      window.setTimeout(() => {
        seq += 1;
        deliver("gateway:frame", { server: SERVER, frame: { op: "dm.remove", d: { room_id: id }, s: seq } });
      }, 20);
      return new Response(null, { status: 204 });
    }
    if (path === "/knock") {
      // `limit`: the fourth knock inside an hour, refused as the server does,
      // with 19 minutes 10 seconds to go.
      return query.has("limit") ? refuse(429, "RATE_LIMITED", "Slow down a little.", 1_150_000) : new Response(null, { status: 204 });
    }
    if (path === "/links/preview") {
      if (previewsHeld) await previewsHeld;
      const urls = Array.isArray(body.urls) ? body.urls.map(String) : [];
      return json(urls.flatMap((wanted): LinkPreview[] => (previews[wanted] ? [previews[wanted]] : [])));
    }
    return refuse(404, "NOT_FOUND", "Not in this fixture.");
  };

  return {
    note,
    deliver,
    frame: (frame) => {
      seq += 1;
      deliver("gateway:frame", { server: SERVER, frame: { ...frame, s: seq } });
    },
    newMessage,
    older,
    held: (room) => store[room] ?? [],
    wake: () => {
      asleep = false;
    },
    signIn: (server, state) => {
      shared[server] = { ...state, sessionId: `${EPOCH}-${new URL(server).hostname}` };
      deliver("next:signedin", { v: 1, server });
    },
    releasePreviews: () => releasePreviews(),
  };
}
