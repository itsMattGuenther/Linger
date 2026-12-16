/**
 * Two windows, one connection (docs/design/architecture.md): the owner
 * connects and folds frames; a viewer opens partway
 * through, catches up from the owner's snapshot over the bus, borrows its
 * sign-in, and asks it to do what only it may. Each window is its own copy of
 * the store module, as each Tauri window is its own page.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Message } from "../../generated/Message";
import type { Room } from "../../generated/Room";
import type { ServerFrame } from "../../generated/ServerFrame";
import type { User } from "../../generated/User";
import { ask, OWNER } from "./bus";
import { CLOSED, LET_IN, NOTIFY, type Outcome, PASSWORD, SHARED, type SharedMessage, type VoiceControlQuestion } from "./share";
import { ANYWHERE } from "./talkHold";
import { pressVoiceControl } from "./voiceControl";

// What the Rust core's `app.emit` reaches in the owner: the store's own
// listeners.
type Handler = (event: { payload: unknown }) => void;
const ownerCore = new Map<string, Handler>();

// Every command the pages send to the core, so a test can see what reached the wire.
const invoked: { cmd: string; args: Record<string, unknown> }[] = [];
/** Commands the core refuses, to see what a failure does. */
const failing = new Set<string>();
vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: async (cmd: string, args: Record<string, unknown>) => {
    invoked.push({ cmd, args });
    if (failing.has(cmd)) throw new Error(`no ${cmd} today`);
    return true;
  },
}));

/** Frames the owner sent upstream through the core. */
function sentFrames(): unknown[] {
  return invoked.filter((call) => call.cmd === "gateway_send").map((call) => call.args.frame);
}
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, handler: Handler) => {
    ownerCore.set(name, handler);
    return () => ownerCore.delete(name);
  },
  emit: async () => undefined,
  emitTo: async () => undefined,
}));
vi.mock("@tauri-apps/api/webviewWindow", () => ({ getCurrentWebviewWindow: () => ({ label: "main", listen: async () => () => undefined }) }));
// What the owner tells the notifier you're looking at, newest last.
const viewed = vi.hoisted(() => [] as unknown[]);
vi.mock("../../lib/notify", () => ({ considerFrame: () => undefined, setViewing: (at: unknown) => viewed.push(at) }));
// Every sound a store played. Only the owner's store has side effects, so
// these are the list window's; a test hands the chat window its own player.
const played = vi.hoisted(() => [] as string[]);
vi.mock("../../lib/sound", () => ({
  playKnock: () => false,
  playSound: async (cue: string) => {
    played.push(cue);
    return true;
  },
}));

const HOME = "https://home.example";

function person(id: string, name: string): User {
  return {
    id,
    username: name,
    display_name: name,
    is_host: false,
    is_cohost: false,
    style: { font_key: "inter", weight: 400, italic: false, fill: { kind: "solid", color: "azure" }, effect: "none", msg_font_key: null },
    status: null,
    entrance_sound: null,
    last_seen_at: null,
  };
}

function room(id: string): Room {
  return { id, slug: id, name: id, topic: null, kind: "room", member_ids: null, position: 0, archived_at: null, last_message_id: null };
}

function message(at: number): Message {
  return {
    id: `m${String(at).padStart(6, "0")}`,
    room_id: "r-general",
    author_id: "u-eli",
    body: `message ${at}`,
    reply_to: null,
    attachments: [],
    reactions: [],
    pinned_at: null,
    edited_at: null,
    deleted_at: null,
    created_at: at,
  };
}

/** An evening: a snapshot, then people coming and going and talking, then a re-identify. */
function evening(): ServerFrame[] {
  const matt = person("u-matt", "matt");
  const eli = person("u-eli", "eli");
  const frames: ServerFrame[] = [];
  const epoch = (session: string, from: number) => {
    let s = 1;
    frames.push({ s, op: "ready", d: { session_id: session, user: matt, users: [matt, eli], rooms: [room("r-general")], dms: [], presence: [] } });
    for (let at = from; at < from + 8; at += 1) {
      s += 1;
      // A knock is the frame that shows a mistake: applying it twice is two
      // cards, where a presence or message frame applied twice looks the same.
      frames.push(
        at % 4 === 1
          ? { s, op: "knock", d: { from_user_id: "u-eli" } }
          : at % 2 === 0
            ? { s, op: "message.create", d: message(at) }
            : { s, op: "presence.update", d: { user_id: "u-eli", state: at % 3 === 0 ? "away" : "in_room", room_id: at % 3 === 0 ? null : "r-general", away_message: null } },
      );
    }
  };
  epoch("session-a", 10);
  epoch("session-b", 30);
  return frames;
}

function fakeOwnerApi(tokens: string[]) {
  let issued = 0;
  const api = {
    baseUrl: HOME,
    accessToken: vi.fn(async (force = false) => {
      if (force) issued += 1;
      return { token: tokens[issued] ?? "exhausted", expiresAt: Date.now() + 600_000 };
    }),
    heldToken: () => ({ token: tokens[issued] ?? "exhausted", expiresAt: Date.now() + 600_000 }),
    put: vi.fn(async () => undefined),
    delete: vi.fn(async () => undefined),
    changePassword: vi.fn(async (_request: { current_password: string }) => false),
    post: vi.fn(async () => undefined),
    get: vi.fn(async () => []),
    answerDeviceLink: vi.fn(async (_code: string, _allow: boolean) => undefined),
  };
  return api;
}

/** The owner and one viewer; `viewerLabel` is the viewer's window (`chat`, one conversation in its own, by default). */
async function windows(viewerLabel = "chat") {
  const { memoryHub } = await import("./bus.memory");
  const hub = memoryHub();

  vi.resetModules();
  const owner = {
    gateway: await import("../../lib/gateway"),
    // The owner's own copy, so a refusal built here is one it recognises.
    api: await import("../../lib/api"),
    share: await import("./share"),
    presence: await import("../../lib/watchPresence"),
    bus: hub.bus("main"),
  };
  vi.resetModules();
  const viewer = {
    gateway: await import("../../lib/gateway"),
    mirror: await import("./mirror"),
    bus: hub.bus(viewerLabel),
  };

  /** The Rust core emitting one frame: every window receives it, in order. */
  const core = (frame: ServerFrame) => {
    ownerCore.get("gateway:frame")?.({ payload: { server: HOME, frame } });
    hub.broadcast("gateway:frame", { server: HOME, frame });
  };
  return { hub, owner, viewer, core };
}

describe("a viewer window sharing the owner's connection", () => {
  beforeEach(() => {
    ownerCore.clear();
    invoked.length = 0;
    failing.clear();
    played.length = 0;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-09-25T22:52:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  for (const openAt of [0, 1, 4, 9, 10, 13, 18]) {
    it(`ends in the owner's exact state when it opens after ${openAt} frames`, async () => {
      const { owner, viewer, core } = await windows();
      const api = fakeOwnerApi(["token-1", "token-2"]);
      await owner.gateway.connect(api as never);
      await owner.share.shareAsOwner(owner.bus, () => new Map([[HOME, api as never]]));

      const frames = evening();
      frames.slice(0, openAt).forEach(core);
      const following = viewer.mirror.followOwner(viewer.bus);
      // Frames keep arriving while the viewer is asking and being answered.
      frames.slice(openAt, openAt + 3).forEach(core);
      const follower = await following;
      frames.slice(openAt + 3).forEach(core);

      const strip = (state: ReturnType<typeof owner.gateway.serverState>) => ({ ...state, streams: {} });
      expect(strip(viewer.gateway.serverState(HOME))).toEqual(strip(owner.gateway.serverState(HOME)));
      expect(viewer.gateway.positionOf(HOME)).toEqual(owner.gateway.snapshotOf(HOME).position);
      follower.stop();
    });
  }

  it("applies a frame delivered to it twice only once", async () => {
    const { owner, viewer, core, hub } = await windows();
    const api = fakeOwnerApi(["token-1"]);
    await owner.gateway.connect(api as never);
    await owner.share.shareAsOwner(owner.bus, () => new Map([[HOME, api as never]]));
    evening().slice(0, 3).forEach(core);
    const follower = await viewer.mirror.followOwner(viewer.bus);

    const knock: ServerFrame = { s: 4, op: "knock", d: { from_user_id: "u-eli" } };
    hub.broadcast("gateway:frame", { server: HOME, frame: knock });
    hub.broadcast("gateway:frame", { server: HOME, frame: knock });
    expect(viewer.gateway.serverState(HOME).knocks).toHaveLength(1);
    follower.stop();
  });

  it("borrows the owner's access token and asks for a new one when it stops working", async () => {
    const { owner, viewer, core } = await windows();
    const api = fakeOwnerApi(["token-1", "token-2"]);
    await owner.gateway.connect(api as never);
    await owner.share.shareAsOwner(owner.bus, () => new Map([[HOME, api as never]]));
    evening().slice(0, 3).forEach(core);
    const follower = await viewer.mirror.followOwner(viewer.bus);

    const borrowed = follower.apis.get(HOME);
    expect(borrowed).toBeDefined();
    await expect(borrowed?.accessToken()).resolves.toMatchObject({ token: "token-1" });
    expect(() => borrowed?.refreshToken).toThrow("a borrowed sign-in has no refresh token");

    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetcher);
    fetcher
      .mockResolvedValueOnce(Response.json({ error: { code: "UNAUTHENTICATED", message: "expired", retry_after_ms: null } }, { status: 401 }))
      .mockResolvedValueOnce(Response.json([]));
    await expect(borrowed?.dms()).resolves.toEqual([]);
    // The owner renewed once, because the viewer named the token that failed.
    expect(api.accessToken).toHaveBeenCalledWith(true);
    const sent = new Headers(fetcher.mock.calls[1]?.[1]?.headers).get("authorization");
    expect(sent).toBe("Bearer token-2");
    follower.stop();
  });

  it("marks a room read through the owner, and every window learns the new position", async () => {
    const { owner, viewer, core } = await windows();
    const api = fakeOwnerApi(["token-1"]);
    await owner.gateway.connect(api as never);
    await owner.share.shareAsOwner(owner.bus, () => new Map([[HOME, api as never]]));
    evening().slice(0, 9).forEach(core);
    const follower = await viewer.mirror.followOwner(viewer.bus);
    expect(owner.gateway.hasNewActivity(owner.gateway.serverState(HOME), "r-general")).toBe(true);

    await follower.intend({ kind: "read", server: HOME, roomId: "r-general", messageId: "m000016" });
    await vi.waitFor(() => expect(viewer.gateway.serverState(HOME).read["r-general"]).toBe("m000016"));
    expect(owner.gateway.serverState(HOME).read["r-general"]).toBe("m000016");
    expect(owner.gateway.hasNewActivity(owner.gateway.serverState(HOME), "r-general")).toBe(false);
    expect(api.put).toHaveBeenCalledWith("/rooms/r-general/read", { last_read_id: "m000016" });
    follower.stop();
  });

  it("puts you in the room the chat window shows, through the owner's presence", async () => {
    const { owner, viewer, core } = await windows();
    const presence = owner.presence;
    const api = fakeOwnerApi(["token-1"]);
    await owner.gateway.connect(api as never);
    await owner.share.shareAsOwner(owner.bus, () => new Map([[HOME, api as never]]));
    const stopPresence = presence.startPresence();
    evening().slice(0, 3).forEach(core);
    presence.setPresenceLive(HOME, true);
    const follower = await viewer.mirror.followOwner(viewer.bus);

    await follower.intend({ kind: "window", focused: true, input: true });
    await follower.intend({ kind: "room", server: HOME, roomId: "r-general" });
    await vi.waitFor(() => expect(sentFrames()).toContainEqual({ op: "room.focus", d: { room_id: "r-general" } }));
    stopPresence();
    follower.stop();
  });

  it("signing back in (after a password change) puts you back in the room you're in", async () => {
    const { owner, viewer, core } = await windows();
    const presence = owner.presence;
    const api = fakeOwnerApi(["token-1"]);
    await owner.gateway.connect(api as never);
    const sharing = await owner.share.shareAsOwner(owner.bus, () => new Map([[HOME, api as never]]));
    const stopPresence = presence.startPresence();
    evening().slice(0, 3).forEach(core);
    presence.setPresenceLive(HOME, true);
    const follower = await viewer.mirror.followOwner(viewer.bus);
    await follower.intend({ kind: "window", focused: true, input: true });
    await follower.intend({ kind: "room", server: HOME, roomId: "r-general" });
    const focused = () => sentFrames().filter((frame) => JSON.stringify(frame) === JSON.stringify({ op: "room.focus", d: { room_id: "r-general" } })).length;
    await vi.waitFor(() => expect(focused()).toBe(1));

    // The list window's link to the server starts over: presence with it.
    presence.dropPresence(HOME);
    presence.setPresenceLive(HOME, true);
    sharing.signInsChanged();
    await vi.waitFor(() => expect(focused()).toBe(2));
    stopPresence();
    follower.stop();
  });

  it("tells the notifier what you're reading only while its window has focus", async () => {
    const { owner, viewer, core } = await windows();
    const api = fakeOwnerApi(["token-1"]);
    await owner.gateway.connect(api as never);
    const sharing = await owner.share.shareAsOwner(owner.bus, () => new Map([[HOME, api as never]]));
    evening().slice(0, 3).forEach(core);
    const follower = await viewer.mirror.followOwner(viewer.bus);
    viewed.length = 0;

    await follower.intend({ kind: "room", server: HOME, roomId: "r-general" });
    await follower.intend({ kind: "window", focused: true, input: true });
    await vi.waitFor(() => expect(viewed.at(-1)).toEqual({ server: HOME, roomId: "r-general" }));
    // Over to the list, or another app: a message there should reach you again.
    await follower.intend({ kind: "window", focused: false, input: false });
    await vi.waitFor(() => expect(viewed.at(-1)).toBeNull());
    await follower.intend({ kind: "window", focused: true, input: true });
    await vi.waitFor(() => expect(viewed.at(-1)).toEqual({ server: HOME, roomId: "r-general" }));
    // Gone without a word: nothing is being read.
    await viewer.bus.send("main", CLOSED, viewer.bus.label);
    await vi.waitFor(() => expect(viewed.at(-1)).toBeNull());
    sharing.stop();
    follower.stop();
  });

  it("does what Settings asks of the owner: rules, a password change, Settings itself and signing out", async () => {
    const { owner, viewer, core } = await windows("settings");
    const api = fakeOwnerApi(["token-1"]);
    await owner.gateway.connect(api as never);
    const done: string[] = [];
    const sharing = await owner.share.shareAsOwner(owner.bus, () => new Map([[HOME, api as never]]), {
      opener: {
        side: () => undefined,
        conversation: () => undefined,
        settings: (section, server) => done.push(`settings ${section ?? "-"}${server ? ` on ${server}` : ""}`),
        tool: () => undefined,
      },
      accounts: {
        reauthenticate: async (server, auth) => void done.push(`signed back in to ${server} as ${auth.user.username}`),
        signOut: async (server) => void done.push(`signed out of ${server}`),
      },
    });
    evening().slice(0, 3).forEach(core);
    const follower = await viewer.mirror.followOwner(viewer.bus);
    /** The error the real API throws for a refusal, with the server's words. */
    const refusal = (status: number, message: string) => new owner.api.ApiError(status, { code: "UNAUTHENTICATED", message, retry_after_ms: null });
    api.changePassword.mockImplementation(async (request) => {
      if (request.current_password !== "old-secret") throw refusal(401, "That isn't your current password.");
      // A server from before #496, which answers with nothing.
      return false;
    });

    // A rule: saved by the owner, and every window learns it.
    const rule = { target_user_id: "u-eli", room_id: null };
    const on = await ask<Outcome>(viewer.bus, "main", NOTIFY, { server: HOME, rule, on: true });
    expect(on).toEqual({ problem: null });
    expect(api.put).toHaveBeenCalledWith("/me/notify-rules", rule);
    await vi.waitFor(() => expect(viewer.gateway.serverState(HOME).notifyRules).toEqual([rule]));
    api.delete.mockRejectedValueOnce(refusal(500, "The server is busy."));
    expect(await ask<Outcome>(viewer.bus, "main", NOTIFY, { server: HOME, rule, on: false })).toEqual({ problem: "The server is busy." });

    // A password change, then signing straight back in with the new one.
    const fetched: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      fetched.push(`${init.method} ${url} ${String(init.body)}`);
      const user = { ...owner.gateway.serverState(HOME).me };
      return new Response(JSON.stringify({ access_token: "a", refresh_token: "r", expires_in: 600, user }), { status: 200 });
    });
    // A server busy checking other people's passwords says so, in its own words (#538).
    api.changePassword.mockRejectedValueOnce(
      new owner.api.ApiError(429, { code: "RATE_LIMITED", message: "The server is busy letting other people in. Try again in a moment.", retry_after_ms: 5_000 }),
    );
    const busy = await ask<Outcome>(viewer.bus, "main", PASSWORD, { server: HOME, current: "old-secret", next: "new-secret-1" });
    expect(busy).toEqual({ problem: "The server is busy letting other people in. Try again in a moment." });
    const wrong = await ask<Outcome>(viewer.bus, "main", PASSWORD, { server: HOME, current: "nope", next: "new-secret-1" });
    expect(wrong).toEqual({ problem: "That isn't your current password." });
    expect(fetched).toEqual([]);
    const right = await ask<Outcome>(viewer.bus, "main", PASSWORD, { server: HOME, current: "old-secret", next: "new-secret-1" });
    expect(right).toEqual({ problem: null });
    // What the app runs on goes with any sign-in (#1085): nothing it knows, in this test.
    expect(fetched).toEqual([`POST ${HOME}/api/v1/auth/login {"username":"matt","password":"new-secret-1","device":"other"}`]);
    // A server from #496 on hands the sign-in a fresh pair, which it carries
    // on with: no signing in again.
    api.changePassword.mockResolvedValueOnce(true);
    const carried = await ask<Outcome>(viewer.bus, "main", PASSWORD, { server: HOME, current: "old-secret", next: "new-secret-2" });
    expect(carried).toEqual({ problem: null });
    expect(fetched).toHaveLength(1);
    vi.unstubAllGlobals();

    // Letting one of your other devices in (#1086), or not, with what the server said when it refused.
    expect(await ask<Outcome>(viewer.bus, "main", LET_IN, { server: HOME, code: "k7qfm2xd", allow: true })).toEqual({ problem: null });
    expect(api.answerDeviceLink).toHaveBeenLastCalledWith("k7qfm2xd", true);
    api.answerDeviceLink.mockRejectedValueOnce(new owner.api.ApiError(409, { code: "CONFLICT", message: "Nothing has used that code yet.", retry_after_ms: null }));
    expect(await ask<Outcome>(viewer.bus, "main", LET_IN, { server: HOME, code: "k7qfm2xd", allow: false })).toEqual({ problem: "Nothing has used that code yet." });
    expect(api.answerDeviceLink).toHaveBeenLastCalledWith("k7qfm2xd", false);
    expect(await ask<Outcome>(viewer.bus, "main", LET_IN, { server: "https://elsewhere.example", code: "k7qfm2xd", allow: true })).toEqual({
      problem: "You're not signed in to that server any more.",
    });

    await follower.intend({ kind: "settings", section: "invites" });
    // On one of your servers (#719); a server you aren't signed in to isn't passed on.
    await follower.intend({ kind: "settings", section: "profile", server: HOME });
    await follower.intend({ kind: "settings", section: "profile", server: "https://elsewhere.example" });
    await follower.intend({ kind: "signout", server: HOME });
    await follower.intend({ kind: "signout", server: "https://elsewhere.example" });
    await vi.waitFor(() =>
      expect(done).toEqual([
        `signed back in to ${HOME} as matt`,
        "settings invites",
        `settings profile on ${HOME}`,
        "settings profile",
        `signed out of ${HOME}`,
      ]),
    );
    sharing.stop();
    follower.stop();
  });

  it("a saved server not reached yet reaches Settings, which can sign out of it; one it doesn't know of it can't (#1040)", async () => {
    const { hub, owner, viewer, core } = await windows("settings");
    const api = fakeOwnerApi(["token-1"]);
    await owner.gateway.connect(api as never);
    const GONE = "https://linger.gone.example";
    const LATE = "https://late.example";
    let waiting: string[] = [GONE];
    const done: string[] = [];
    const sharing = await owner.share.shareAsOwner(owner.bus, () => new Map([[HOME, api as never]]), {
      accounts: {
        reauthenticate: async () => undefined,
        signOut: async (server) => void done.push(`signed out of ${server}`),
      },
      waiting: () => waiting,
    });
    evening().slice(0, 3).forEach(core);
    const follower = await viewer.mirror.followOwner(viewer.bus);
    // The owner's answer carries it.
    expect(follower.waiting).toEqual([GONE]);
    const heard: (readonly string[])[] = [];
    follower.onWaiting((now) => heard.push(now));

    // Another one, and every window hears the new list.
    waiting = [GONE, LATE];
    sharing.waitingChanged();
    await vi.waitFor(() => expect(follower.waiting).toEqual([GONE, LATE]));
    expect(heard).toEqual([[GONE, LATE]]);
    // An older word from the same list window that arrives late changes nothing.
    const said = await new Promise<{ owner: string; n: number }>((settle) => {
      void hub.bus("spy").listen<{ owner: string; n: number }>(owner.share.WAITING, settle);
      sharing.waitingChanged();
    });
    expect(heard).toHaveLength(2);
    hub.broadcast(owner.share.WAITING, { v: 1, owner: said.owner, n: said.n - 1, servers: [GONE] });
    expect(follower.waiting).toEqual([GONE, LATE]);
    expect(heard).toHaveLength(2);
    // A list window started afresh counts from the start again, and is heard.
    hub.broadcast(owner.share.WAITING, { v: 1, owner: "a-new-list-window", n: 0, servers: [LATE] });
    expect(follower.waiting).toEqual([LATE]);

    // Signing out of one the owner is still trying goes through, and of a
    // server it has never heard of doesn't.
    await follower.intend({ kind: "signout", server: GONE });
    await follower.intend({ kind: "signout", server: "https://elsewhere.example" });
    await follower.intend({ kind: "signout", server: HOME });
    await vi.waitFor(() => expect(done).toEqual([`signed out of ${GONE}`, `signed out of ${HOME}`]));
    sharing.stop();
    follower.stop();
  });

  it("going away from Settings goes through the owner's presence, and so does coming back", async () => {
    const { owner, viewer, core } = await windows("settings");
    const presence = owner.presence;
    const api = fakeOwnerApi(["token-1"]);
    await owner.gateway.connect(api as never);
    const sharing = await owner.share.shareAsOwner(owner.bus, () => new Map([[HOME, api as never]]));
    const stopPresence = presence.startPresence();
    evening().slice(0, 3).forEach(core);
    presence.setPresenceLive(HOME, true);
    const follower = await viewer.mirror.followOwner(viewer.bus);

    await follower.intend({ kind: "away", server: HOME, message: "walking the dog" });
    await vi.waitFor(() => expect(JSON.stringify(sentFrames().at(-1))).toContain("walking the dog"));
    await follower.intend({ kind: "away", server: "https://elsewhere.example", message: "not here" });
    await follower.intend({ kind: "away", server: HOME, message: null });
    await vi.waitFor(() => expect(JSON.stringify(sentFrames().at(-1))).not.toContain("walking the dog"));
    expect(JSON.stringify(sentFrames())).not.toContain("not here");
    stopPresence();
    sharing.stop();
    follower.stop();
  });

  it("takes you out of the room when the chat window goes, even if it never said so", async () => {
    const { owner, viewer, core } = await windows();
    const presence = owner.presence;
    const api = fakeOwnerApi(["token-1"]);
    await owner.gateway.connect(api as never);
    await owner.share.shareAsOwner(owner.bus, () => new Map([[HOME, api as never]]));
    const stopPresence = presence.startPresence();
    evening().slice(0, 3).forEach(core);
    presence.setPresenceLive(HOME, true);
    const follower = await viewer.mirror.followOwner(viewer.bus);

    await follower.intend({ kind: "window", focused: true, input: true });
    await follower.intend({ kind: "room", server: HOME, roomId: "r-general" });
    await vi.waitFor(() => expect(sentFrames()).toContainEqual({ op: "room.focus", d: { room_id: "r-general" } }));
    // The desktop shell reports the window gone (a crash, or the desktop's own close).
    await viewer.bus.send("main", CLOSED, viewer.bus.label);
    await vi.waitFor(() => expect(sentFrames().at(-1)).toEqual({ op: "room.focus", d: { room_id: null } }));
    stopPresence();
    follower.stop();
  });

  it("pops a tab out into its own window, sends it back, and shows a popped-out conversation in its window", async () => {
    // The viewer here is the popped-out window itself.
    const { owner, viewer, core } = await windows("chat-5f1e");
    const api = fakeOwnerApi(["token-1"]);
    await owner.gateway.connect(api as never);
    const opened: string[] = [];
    const sharing = await owner.share.shareAsOwner(owner.bus, () => new Map([[HOME, api as never]]), {
      opener: {
        side: (server, roomId) => opened.push(`side ${server} ${roomId}`),
        conversation: (server, roomId, kind) => opened.push(`own ${server} ${roomId} ${kind}`),
        settings: (section) => opened.push(`settings ${section ?? ""}`),
        tool: () => undefined,
      },
    });
    evening().slice(0, 3).forEach(core);
    const follower = await viewer.mirror.followOwner(viewer.bus);

    // Nothing popped out: the list opens conversations beside itself.
    sharing.open(HOME, "r-general");
    expect(opened).toEqual([`side ${HOME} r-general`]);

    await follower.intend({ kind: "popout", server: HOME, roomId: "r-general" });
    await vi.waitFor(() => expect(opened.at(-1)).toBe(`own ${HOME} r-general room`));
    // Once that window shows it, opening it from the list brings that window forward.
    await follower.intend({ kind: "room", server: HOME, roomId: "r-general" });
    await vi.waitFor(() => {
      sharing.open(HOME, "r-general");
      expect(opened.at(-1)).toBe(`own ${HOME} r-general room`);
    });

    await follower.intend({ kind: "tabs", server: HOME, roomId: "r-general" });
    await vi.waitFor(() => expect(opened.at(-1)).toBe(`side ${HOME} r-general`));
    // Nobody can pop out a conversation on a server the owner isn't signed in to, or one that doesn't exist.
    const before = opened.length;
    await follower.intend({ kind: "popout", server: "https://elsewhere.example", roomId: "r-general" });
    await follower.intend({ kind: "popout", server: HOME, roomId: "r-nowhere" });
    await new Promise((settle) => setTimeout(settle, 20));
    expect(opened).toHaveLength(before);
    sharing.stop();
    follower.stop();
  });

  it("switching to windows opens every conversation in its own window, and every window hears of it", async () => {
    const { owner, viewer, core } = await windows();
    const api = fakeOwnerApi(["token-1"]);
    await owner.gateway.connect(api as never);
    const opened: string[] = [];
    const items = new Map<string, string>();
    const store = { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value) };
    const modes: string[] = [];
    const sharing = await owner.share.shareAsOwner(owner.bus, () => new Map([[HOME, api as never]]), {
      opener: {
        side: (_server, roomId) => opened.push(`side ${roomId}`),
        conversation: (_server, roomId, kind) => opened.push(`own ${roomId} ${kind}`),
        settings: () => undefined,
        tool: () => undefined,
      },
      store,
      // The list window hears it too, to move its own tabs (it doesn't hear its own broadcast).
      list: { addServer: () => undefined, setPrefs: () => undefined, conversations: (mode) => modes.push(mode) },
    });
    evening().slice(0, 3).forEach(core);
    const follower = await viewer.mirror.followOwner(viewer.bus);
    const heard: unknown[] = [];
    await viewer.bus.listen(owner.share.MODE, (message) => heard.push(message));

    await follower.intend({ kind: "conversations", mode: "windows" });
    await vi.waitFor(() => expect(heard).toEqual([{ v: 1, mode: "windows" }]));
    expect(items.get("linger.next.conversations")).toBe("windows");
    sharing.open(HOME, "r-general");
    expect(opened).toEqual(["own r-general room"]);

    // Something that isn't a mode changes nothing.
    await follower.intend({ kind: "conversations", mode: "stacked" as never });
    await follower.intend({ kind: "conversations", mode: "tabs" });
    await vi.waitFor(() => expect(heard).toEqual([{ v: 1, mode: "windows" }, { v: 1, mode: "tabs" }]));
    expect(modes).toEqual(["windows", "tabs"]);
    sharing.open(HOME, "r-general");
    expect(opened.at(-1)).toBe("side r-general");
    sharing.stop();
    follower.stop();
  });

  it("a server signed out of is let go by every open window: its sign-in, its state, its frames", async () => {
    const { hub, owner, viewer, core } = await windows();
    const api = fakeOwnerApi(["token-1"]);
    await owner.gateway.connect(api as never);
    await owner.share.shareAsOwner(owner.bus, () => new Map([[HOME, api as never]]));
    const frames = evening();
    frames.slice(0, 3).forEach(core);
    const follower = await viewer.mirror.followOwner(viewer.bus);
    const heard: string[] = [];
    follower.onSignedOut((server) => heard.push(server));
    expect(viewer.gateway.serverState(HOME).me?.id).toBe("u-matt");

    // Somebody else's server going is nothing to this window.
    hub.broadcast(owner.share.SIGNED_OUT, { v: 1, server: "https://elsewhere.example" });
    expect(heard).toEqual([]);

    hub.broadcast(owner.share.SIGNED_OUT, { v: 1, server: HOME });
    expect(heard).toEqual([HOME]);
    expect(follower.apis.has(HOME)).toBe(false);
    expect(viewer.gateway.serverState(HOME).me).toBeNull();
    // What the server says after is no longer this window's business.
    frames.slice(3, 6).forEach(core);
    expect(viewer.gateway.serverState(HOME).me).toBeNull();
    // Heard once, however often it's said.
    hub.broadcast(owner.share.SIGNED_OUT, { v: 1, server: HOME });
    expect(heard).toEqual([HOME]);
    follower.stop();
  });

  it("a server signed in to after a window opened is taken up there, frames and all", async () => {
    const { hub, owner, viewer, core } = await windows();
    const AWAY = "https://away.example";
    const home = fakeOwnerApi(["token-1"]);
    // Once gated, the owner's answer about the new server waits on its token.
    const lent = { token: "away-1", expiresAt: Date.now() + 600_000 };
    let gated = false;
    let lendNow: () => void = () => undefined;
    const away = {
      ...fakeOwnerApi(["away-1"]),
      baseUrl: AWAY,
      accessToken: vi.fn(() => (gated ? new Promise<typeof lent>((settle) => (lendNow = () => settle(lent))) : Promise.resolve(lent))),
      heldToken: () => lent,
    };
    await owner.gateway.connect(home as never);
    const signedIn = new Map<string, unknown>([[HOME, home]]);
    await owner.share.shareAsOwner(owner.bus, () => signedIn as never);
    evening().slice(0, 3).forEach(core);
    const follower = await viewer.mirror.followOwner(viewer.bus);
    const heard: string[] = [];
    follower.onSignedIn((server) => heard.push(server));
    expect(follower.apis.has(AWAY)).toBe(false);

    // The list window signs in to another server, and says so.
    await owner.gateway.connect(away as never);
    signedIn.set(AWAY, away);
    const awayFrame = (frame: ServerFrame) => {
      ownerCore.get("gateway:frame")?.({ payload: { server: AWAY, frame } });
      hub.broadcast("gateway:frame", { server: AWAY, frame });
    };
    const [ready, ...rest] = evening();
    if (!ready) return;
    awayFrame(ready);
    gated = true;
    const asked = away.accessToken.mock.calls.length;
    hub.broadcast(owner.share.SIGNED_IN, { v: 1, server: AWAY });
    // Something happens there while the window is catching up with it.
    await vi.waitFor(() => expect(away.accessToken.mock.calls.length).toBeGreaterThan(asked));
    const [meanwhile, ...later] = rest;
    if (meanwhile) awayFrame(meanwhile);
    gated = false;
    lendNow();
    await vi.waitFor(() => expect(heard).toEqual([AWAY]));
    expect(viewer.gateway.serverState(AWAY)).toEqual(owner.gateway.serverState(AWAY));
    expect(follower.apis.has(AWAY)).toBe(true);
    expect(viewer.gateway.serverState(AWAY).me?.id).toBe("u-matt");
    await expect(follower.apis.get(AWAY)?.accessToken()).resolves.toMatchObject({ token: "away-1" });
    // What it says from now on reaches this window, once.
    later.slice(0, 2).forEach(awayFrame);
    expect(viewer.gateway.serverState(AWAY)).toEqual(owner.gateway.serverState(AWAY));
    // Heard again, nothing changes.
    hub.broadcast(owner.share.SIGNED_IN, { v: 1, server: AWAY });
    await new Promise((settle) => setTimeout(settle, 10));
    expect(heard).toEqual([AWAY]);

    // Signed out, then back in: taken up again.
    hub.broadcast(owner.share.SIGNED_OUT, { v: 1, server: AWAY });
    expect(follower.apis.has(AWAY)).toBe(false);
    hub.broadcast(owner.share.SIGNED_IN, { v: 1, server: AWAY });
    await vi.waitFor(() => expect(heard).toEqual([AWAY, AWAY]));
    expect(follower.apis.has(AWAY)).toBe(true);
    follower.stop();
  });

  it("a server signed out of while the window was catching up is never taken up", async () => {
    const { hub, owner, viewer, core } = await windows();
    const lent = { token: "token-1", expiresAt: Date.now() + 600_000 };
    let gated = false;
    let lendNow: () => void = () => undefined;
    const api = {
      ...fakeOwnerApi(["token-1"]),
      // Once gated, the owner's answer waits on this token.
      accessToken: vi.fn(() => (gated ? new Promise<typeof lent>((settle) => (lendNow = () => settle(lent))) : Promise.resolve(lent))),
    };
    await owner.gateway.connect(api as never);
    await owner.share.shareAsOwner(owner.bus, () => new Map([[HOME, api as never]]));
    evening().slice(0, 3).forEach(core);
    gated = true;
    const asked = api.accessToken.mock.calls.length;
    const following = viewer.mirror.followOwner(viewer.bus);
    await vi.waitFor(() => expect(api.accessToken.mock.calls.length).toBeGreaterThan(asked));
    hub.broadcast(owner.share.SIGNED_OUT, { v: 1, server: HOME });
    lendNow();
    const follower = await following;
    expect(follower.apis.has(HOME)).toBe(false);
    expect(viewer.gateway.serverState(HOME).me).toBeNull();
    follower.stop();
  });

  it("what the owner changes while a window is catching up still reaches it", async () => {
    const { owner, viewer, core } = await windows();
    const lent = { token: "token-1", expiresAt: Date.now() + 600_000 };
    let gated = false;
    let lendNow: () => void = () => undefined;
    const api = {
      ...fakeOwnerApi(["token-1"]),
      get: vi.fn(async () => ({ "r-general": "m000012" })),
      accessToken: vi.fn(() => (gated ? new Promise<typeof lent>((settle) => (lendNow = () => settle(lent))) : Promise.resolve(lent))),
    };
    await owner.gateway.connect(api as never);
    await owner.share.shareAsOwner(owner.bus, () => new Map([[HOME, api as never]]));
    evening().slice(0, 3).forEach(core);
    expect(owner.gateway.serverState(HOME).readLoaded).toBe(false);
    gated = true;
    const asked = api.accessToken.mock.calls.length;
    const following = viewer.mirror.followOwner(viewer.bus);
    // The owner has read its state for the answer, and waits on the token...
    await vi.waitFor(() => expect(api.accessToken.mock.calls.length).toBeGreaterThan(asked));
    // ...when where you'd read up to arrives.
    await owner.gateway.loadReadMarkers(api as never);
    expect(owner.gateway.serverState(HOME).readLoaded).toBe(true);
    lendNow();
    const follower = await following;
    expect(viewer.gateway.serverState(HOME).readLoaded).toBe(true);
    expect(viewer.gateway.serverState(HOME).read["r-general"]).toBe("m000012");
    follower.stop();
  });

  it("adding a server and your servers' order go to the list window, checked on the way", async () => {
    const { owner, viewer, core } = await windows("settings");
    const api = fakeOwnerApi(["token-1"]);
    await owner.gateway.connect(api as never);
    const asked: unknown[] = [];
    await owner.share.shareAsOwner(owner.bus, () => new Map([[HOME, api as never]]), {
      list: { addServer: () => asked.push("add"), setPrefs: (prefs) => asked.push(prefs) },
    });
    evening().slice(0, 3).forEach(core);
    const follower = await viewer.mirror.followOwner(viewer.bus);
    await follower.intend({ kind: "addserver" });
    await follower.intend({ kind: "serverprefs", order: [HOME, "https://b.example"], quiet: ["https://b.example"] });
    // Whatever else arrives in a message is dropped, not trusted.
    await follower.intend({ kind: "serverprefs", order: [HOME, 7, null] as never, quiet: "all" as never });
    await vi.waitFor(() =>
      expect(asked).toEqual([
        "add",
        { order: [HOME, "https://b.example"], quiet: ["https://b.example"] },
        { order: [HOME], quiet: [] },
      ]),
    );
    follower.stop();
  });

  it("a server's name or color saved in Settings has the list ask that server again, one it's signed in to only (#536)", async () => {
    const { owner, viewer, core } = await windows("settings");
    const api = fakeOwnerApi(["token-1"]);
    await owner.gateway.connect(api as never);
    const asked: string[] = [];
    await owner.share.shareAsOwner(owner.bus, () => new Map([[HOME, api as never]]), {
      list: { addServer: () => undefined, setPrefs: () => undefined, serverInfo: (server) => asked.push(server) },
    });
    evening().slice(0, 3).forEach(core);
    const follower = await viewer.mirror.followOwner(viewer.bus);
    await follower.intend({ kind: "serverinfo", server: "https://elsewhere.example" });
    await follower.intend({ kind: "serverinfo", server: HOME });
    await vi.waitFor(() => expect(asked).toEqual([HOME]));
    follower.stop();
  });

  it("a window asking to show a conversation gets it where conversations open, even a DM this window hasn't heard of", async () => {
    const { owner, viewer, core } = await windows("chat-5f1e");
    const api = fakeOwnerApi(["token-1"]);
    await owner.gateway.connect(api as never);
    const opened: string[] = [];
    const items = new Map<string, string>();
    const store = { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value) };
    await owner.share.shareAsOwner(owner.bus, () => new Map([[HOME, api as never]]), {
      opener: {
        side: (_server, roomId, messageId) => opened.push(`side ${roomId}${messageId ? ` at ${messageId}` : ""}`),
        conversation: (_server, roomId, kind, messageId) => opened.push(`own ${roomId} ${kind}${messageId ? ` at ${messageId}` : ""}`),
        settings: () => undefined,
        tool: (which) => opened.push(`tool ${which}`),
      },
      store,
    });
    evening().slice(0, 3).forEach(core);
    const follower = await viewer.mirror.followOwner(viewer.bus);
    // Search and Media, and a hit opened at its message: beside the list.
    await follower.intend({ kind: "tool", which: "search" });
    await follower.intend({ kind: "tool", which: "settings" as never });
    await follower.intend({ kind: "open", server: HOME, roomId: "r-general", conversation: "room", messageId: "m000005" });
    await vi.waitFor(() => expect(opened).toEqual(["tool search", "side r-general at m000005"]));
    opened.length = 0;
    await follower.intend({ kind: "open", server: HOME, roomId: "d-new", conversation: "dm" });
    await vi.waitFor(() => expect(opened).toEqual(["side d-new"]));
    items.set("linger.next.conversations", "windows");
    await follower.intend({ kind: "open", server: HOME, roomId: "d-new", conversation: "dm", messageId: "m000009" });
    await vi.waitFor(() => expect(opened).toEqual(["side d-new", "own d-new dm at m000009"]));
    // A server this computer isn't signed in to opens nothing.
    await follower.intend({ kind: "open", server: "https://elsewhere.example", roomId: "d-new", conversation: "dm" });
    await new Promise((settle) => setTimeout(settle, 10));
    expect(opened).toHaveLength(2);
    follower.stop();
  });

  it("tells which servers were signed out of between two lists", () => {
    return import("./share").then(({ leftOut }) => {
      expect(leftOut(["a", "b", "c"], ["c", "a"])).toEqual(["b"]);
      expect(leftOut(["a"], [])).toEqual(["a"]);
      expect(leftOut([], ["a"])).toEqual([]);
    });
  });

  it("the tabs beside the list count as where you are, as a window would, and are never taken for a conversation's own window (#337)", async () => {
    const { owner, core } = await windows();
    const presence = owner.presence;
    const api = fakeOwnerApi(["token-1"]);
    await owner.gateway.connect(api as never);
    const opened: string[] = [];
    const sharing = await owner.share.shareAsOwner(owner.bus, () => new Map([[HOME, api as never]]), {
      opener: {
        side: (_server, roomId) => opened.push(`side ${roomId}`),
        conversation: (_server, roomId) => opened.push(`own ${roomId}`),
        settings: () => undefined,
        tool: () => undefined,
      },
    });
    const stopPresence = presence.startPresence();
    evening().slice(0, 3).forEach(core);
    presence.setPresenceLive(HOME, true);

    // Unfolded on #general: you're in it, with nothing sent through the shell.
    sharing.local({ kind: "window", focused: true, input: true });
    sharing.local({ kind: "room", server: HOME, roomId: "r-general" });
    await vi.waitFor(() => expect(sentFrames()).toContainEqual({ op: "room.focus", d: { room_id: "r-general" } }));
    // Opened again from the list: it stays beside the list, not in a window of its own.
    sharing.open(HOME, "r-general");
    expect(opened).toEqual(["side r-general"]);
    // What it asks for is done, as any window's asking is.
    sharing.local({ kind: "read", server: HOME, roomId: "r-general", messageId: "m000016" });
    await vi.waitFor(() => expect(api.put).toHaveBeenCalledWith("/rooms/r-general/read", { last_read_id: "m000016" }));

    // Folded away: out of the room.
    sharing.local({ kind: "closing" });
    await vi.waitFor(() => expect(sentFrames().at(-1)).toEqual({ op: "room.focus", d: { room_id: null } }));
    stopPresence();
    sharing.stop();
  });

  it("joins, talks and leaves voice through the owner, and every window sees the seat", async () => {
    const { owner, viewer, core } = await windows();
    const api = fakeOwnerApi(["token-1"]);
    await owner.gateway.connect(api as never);
    await owner.share.shareAsOwner(owner.bus, () => new Map([[HOME, api as never]]));
    evening().slice(0, 3).forEach(core);
    const follower = await viewer.mirror.followOwner(viewer.bus);

    await follower.intend({ kind: "voice.join", server: HOME, roomId: "r-general" });
    await vi.waitFor(() => expect(invoked.map((call) => call.cmd)).toContain("voice_join"));
    await vi.waitFor(() => expect(viewer.gateway.serverState(HOME).myVoice?.roomId).toBe("r-general"));
    expect(owner.gateway.serverState(HOME).myVoice?.roomId).toBe("r-general");

    await pressVoiceControl(viewer.bus, { control: "mute", on: true }, () => undefined);
    await vi.waitFor(() => expect(viewer.gateway.serverState(HOME).myVoice?.muted).toBe(true));

    await pressVoiceControl(viewer.bus, { control: "leave" }, () => undefined);
    await vi.waitFor(() => expect(invoked.map((call) => call.cmd)).toContain("voice_leave"));
    await vi.waitFor(() => expect(viewer.gateway.serverState(HOME).myVoice).toBeNull());
    expect(owner.gateway.serverState(HOME).myVoice).toBeNull();
    follower.stop();
  });

  it("somebody starting to talk tells the other windows your voice seat, and nothing else, which they keep as it was (#533)", async () => {
    const { owner, viewer, core } = await windows();
    const api = fakeOwnerApi(["token-1"]);
    await owner.gateway.connect(api as never);
    await owner.share.shareAsOwner(owner.bus, () => new Map([[HOME, api as never]]));
    evening().slice(0, 9).forEach(core);
    const follower = await viewer.mirror.followOwner(viewer.bus);
    await follower.intend({ kind: "voice.join", server: HOME, roomId: "r-general" });
    await vi.waitFor(() => expect(viewer.gateway.serverState(HOME).myVoice?.roomId).toBe("r-general"));

    const heard: SharedMessage[] = [];
    const stop = await viewer.bus.listen<SharedMessage>(SHARED, (message) => heard.push(message));
    const before = viewer.gateway.serverState(HOME);
    ownerCore.get("voice:speaking")?.({ payload: { server: HOME, peer: "s-eli", speaking: true } });
    await vi.waitFor(() => expect(viewer.gateway.serverState(HOME).myVoice?.speaking).toEqual({ "s-eli": true }));
    expect(heard.map((message) => Object.keys(message.shared))).toEqual([["myVoice"]]);
    // What didn't change is the very same as before, so nothing drawn from it is drawn again.
    const after = viewer.gateway.serverState(HOME);
    expect(after.read).toBe(before.read);
    expect(after.notifyRules).toBe(before.notifyRules);
    expect(after.blocked).toBe(before.blocked);

    // A frame that changes none of them sends nothing at all.
    core({ s: 18, op: "presence.update", d: { user_id: "u-eli", state: "away", room_id: null, away_message: null } });
    await vi.waitFor(() => expect(viewer.gateway.serverState(HOME).presence.find((entry) => entry.user_id === "u-eli")?.state).toBe("away"));
    expect(heard).toHaveLength(1);
    stop();
    follower.stop();
  });

  it("Mute, Deafen and Leave pressed in the chat window sound there once they're done, and never in the list window too (#241)", async () => {
    const { owner, viewer, core } = await windows();
    const api = fakeOwnerApi(["token-1"]);
    await owner.gateway.connect(api as never);
    await owner.share.shareAsOwner(owner.bus, () => new Map([[HOME, api as never]]));
    evening().slice(0, 3).forEach(core);
    const follower = await viewer.mirror.followOwner(viewer.bus);
    await follower.intend({ kind: "voice.join", server: HOME, roomId: "r-general" });
    await vi.waitFor(() => expect(owner.gateway.serverState(HOME).myVoice?.audio).toBeDefined());

    // What the chat window played, with the owner's seat as it was at that
    // moment: the change is made before its sound, never after.
    const heard: string[] = [];
    const press = (question: VoiceControlQuestion) =>
      pressVoiceControl(viewer.bus, question, (cue) => {
        const mine = owner.gateway.serverState(HOME).myVoice;
        heard.push(`${cue}: ${mine === null ? "out of voice" : `${mine.muted ? "muted" : "open"}, ${mine.deafened ? "deafened" : "hearing"}`}`);
      });
    await press({ control: "mute", on: true });
    await press({ control: "deafen", on: true });
    await press({ control: "deafen", on: false });
    await press({ control: "mute", on: false });
    // Already open: nothing changed, so nothing to confirm.
    await press({ control: "mute", on: false });
    expect(heard).toEqual(["mute: muted, hearing", "deafen: muted, deafened", "undeafen: muted, hearing", "unmute: open, hearing"]);
    expect(played).toEqual([]);

    // The list window's own voice bar still sounds in the list window.
    await owner.gateway.setVoiceMuted(HOME, true);
    expect(played).toEqual(["mute"]);
    expect(heard).toHaveLength(4);

    await press({ control: "leave" });
    expect(heard.at(-1)).toBe("voice-leave: out of voice");
    expect(invoked.map((call) => call.cmd)).toContain("voice_leave");
    expect(played).toEqual(["mute"]);
    follower.stop();
  });

  it("a change pressed in the chat window that fails makes no sound in either window (#241)", async () => {
    const { owner, viewer, core } = await windows();
    const api = fakeOwnerApi(["token-1"]);
    await owner.gateway.connect(api as never);
    await owner.share.shareAsOwner(owner.bus, () => new Map([[HOME, api as never]]));
    evening().slice(0, 3).forEach(core);
    const follower = await viewer.mirror.followOwner(viewer.bus);
    await follower.intend({ kind: "voice.join", server: HOME, roomId: "r-general" });
    await vi.waitFor(() => expect(owner.gateway.serverState(HOME).myVoice?.audio).toBeDefined());

    failing.add("voice_controls");
    const heard: string[] = [];
    await expect(pressVoiceControl(viewer.bus, { control: "mute", on: true }, (cue) => heard.push(cue))).resolves.toBeNull();
    expect(heard).toEqual([]);
    expect(played).toEqual([]);
    // As from the list window's own bar: a change the core couldn't make
    // leaves voice rather than leaving the microphone in doubt.
    await vi.waitFor(() => expect(viewer.gateway.serverState(HOME).myVoice).toBeNull());
    follower.stop();
  });

  it("push-to-talk opens the microphone only while the key is held, and only when it is on", async () => {
    const { owner, viewer, core } = await windows();
    const api = fakeOwnerApi(["token-1"]);
    await owner.gateway.connect(api as never);
    await owner.share.shareAsOwner(owner.bus, () => new Map([[HOME, api as never]]));
    evening().slice(0, 3).forEach(core);
    const follower = await viewer.mirror.followOwner(viewer.bus);
    const controls = () => invoked.filter((call) => call.cmd === "voice_controls").map((call) => call.args.controls);

    // Push-to-talk off: the key does nothing to the microphone.
    await follower.intend({ kind: "voice.join", server: HOME, roomId: "r-general" });
    await vi.waitFor(() => expect(invoked.map((call) => call.cmd)).toContain("voice_join"));
    const before = invoked.length;
    await follower.intend({ kind: "voice.talk", down: true });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(invoked.slice(before)).toEqual([]);
    expect(controls()).toEqual([{ muted: false, deafened: false }]);
    expect(owner.gateway.serverState(HOME).myVoice).toMatchObject({ muted: false, talkHeld: false });
    follower.stop();
  });

  it("with push-to-talk, the key makes no sound in either window, and a Mute chosen in the chat window sounds there, as a real mute (#232, #241)", async () => {
    const saved = new Map([["linger.voice.pushToTalk", "true"]]);
    vi.stubGlobal("window", { localStorage: { getItem: (key: string) => saved.get(key) ?? null, setItem: () => undefined } });
    const { owner, viewer, core } = await windows();
    const api = fakeOwnerApi(["token-1"]);
    await owner.gateway.connect(api as never);
    await owner.share.shareAsOwner(owner.bus, () => new Map([[HOME, api as never]]));
    evening().slice(0, 3).forEach(core);
    const follower = await viewer.mirror.followOwner(viewer.bus);
    await follower.intend({ kind: "voice.join", server: HOME, roomId: "r-general" });
    await vi.waitFor(() => expect(owner.gateway.serverState(HOME).myVoice?.pushToTalk).toBe(true));
    const heard: string[] = [];
    const play = (cue: string) => void heard.push(cue);

    // The key, down and up: the microphone opens and closes, silently.
    await follower.intend({ kind: "voice.talk", down: true });
    await vi.waitFor(() => expect(owner.gateway.serverState(HOME).myVoice?.talkHeld).toBe(true));
    await follower.intend({ kind: "voice.talk", down: false });
    await vi.waitFor(() => expect(owner.gateway.serverState(HOME).myVoice?.talkHeld).toBe(false));
    // Settings turning push-to-talk off and on again mid-call: silent too.
    await follower.intend({ kind: "voice.pushtotalk", on: false, key: "ControlRight" });
    await vi.waitFor(() => expect(owner.gateway.serverState(HOME).myVoice?.pushToTalk).toBe(false));
    await follower.intend({ kind: "voice.pushtotalk", on: true, key: "ControlRight" });
    await vi.waitFor(() => expect(owner.gateway.serverState(HOME).myVoice?.pushToTalk).toBe(true));
    expect(played).toEqual([]);

    // Mute chosen in the chat window: a real mute, confirmed there only.
    await expect(pressVoiceControl(viewer.bus, { control: "mute", on: true }, play)).resolves.toBe("mute");
    await expect(pressVoiceControl(viewer.bus, { control: "mute", on: false }, play)).resolves.toBe("unmute");
    expect(heard).toEqual(["mute", "unmute"]);
    expect(played).toEqual([]);
    follower.stop();
  });

  it("with push-to-talk on, the key held in the chat window opens the microphone and letting go closes it, never muting (#232)", async () => {
    const saved = new Map([["linger.voice.pushToTalk", "true"]]);
    vi.stubGlobal("window", { localStorage: { getItem: (key: string) => saved.get(key) ?? null, setItem: () => undefined } });
    const { owner, viewer, core } = await windows();
    const api = fakeOwnerApi(["token-1"]);
    await owner.gateway.connect(api as never);
    await owner.share.shareAsOwner(owner.bus, () => new Map([[HOME, api as never]]));
    evening().slice(0, 3).forEach(core);
    const follower = await viewer.mirror.followOwner(viewer.bus);

    await follower.intend({ kind: "voice.join", server: HOME, roomId: "r-general" });
    await vi.waitFor(() => expect(owner.gateway.serverState(HOME).myVoice?.pushToTalk).toBe(true));
    const gate = () => invoked.filter((call) => call.cmd === "voice_push_to_talk").map((call) => call.args.closed);
    await vi.waitFor(() => expect(gate()).toEqual([true]));

    await follower.intend({ kind: "voice.talk", down: true });
    await vi.waitFor(() => expect(owner.gateway.serverState(HOME).myVoice?.talkHeld).toBe(true));
    await follower.intend({ kind: "voice.talk", down: false });
    await vi.waitFor(() => expect(owner.gateway.serverState(HOME).myVoice?.talkHeld).toBe(false));
    await vi.waitFor(() => expect(viewer.gateway.serverState(HOME).myVoice?.talkHeld).toBe(false));
    expect(gate()).toEqual([true, false, true]);
    // Never a mute: the room is only ever told the microphone is on.
    expect(owner.gateway.serverState(HOME).myVoice?.muted).toBe(false);
    expect(viewer.gateway.serverState(HOME).myVoice?.muted).toBe(false);
    expect(invoked.filter((call) => call.cmd === "voice_controls").map((call) => call.args.controls)).toEqual([{ muted: false, deafened: false }]);
    follower.stop();
  });

  it("a window that closes with the push-to-talk key still held closes the microphone", async () => {
    const saved = new Map([["linger.voice.pushToTalk", "true"]]);
    vi.stubGlobal("window", { localStorage: { getItem: (key: string) => saved.get(key) ?? null, setItem: () => undefined } });
    const { hub, owner, viewer, core } = await windows();
    const api = fakeOwnerApi(["token-1"]);
    await owner.gateway.connect(api as never);
    await owner.share.shareAsOwner(owner.bus, () => new Map([[HOME, api as never]]));
    evening().slice(0, 3).forEach(core);
    const follower = await viewer.mirror.followOwner(viewer.bus);
    await follower.intend({ kind: "voice.join", server: HOME, roomId: "r-general" });
    await vi.waitFor(() => expect(owner.gateway.serverState(HOME).myVoice?.pushToTalk).toBe(true));

    // Ctrl down, then Ctrl+W: the window is gone before the key comes up.
    await follower.intend({ kind: "voice.talk", down: true });
    await vi.waitFor(() => expect(owner.gateway.serverState(HOME).myVoice?.talkHeld).toBe(true));
    hub.broadcast(owner.share.CLOSED, "chat");
    await vi.waitFor(() => expect(owner.gateway.serverState(HOME).myVoice?.talkHeld).toBe(false));
    expect(invoked.filter((call) => call.cmd === "voice_push_to_talk").at(-1)?.args.closed).toBe(true);

    // A window that let go before it closed changes nothing when it goes.
    await follower.intend({ kind: "voice.talk", down: true });
    await vi.waitFor(() => expect(owner.gateway.serverState(HOME).myVoice?.talkHeld).toBe(true));
    await follower.intend({ kind: "voice.talk", down: false });
    await vi.waitFor(() => expect(owner.gateway.serverState(HOME).myVoice?.talkHeld).toBe(false));
    const said = invoked.length;
    hub.broadcast(owner.share.CLOSED, "chat");
    await new Promise((settle) => setTimeout(settle, 20));
    expect(invoked.slice(said)).toEqual([]);
    expect(owner.gateway.serverState(HOME).myVoice).toMatchObject({ talkHeld: false, muted: false });
    follower.stop();
  });

  /** In voice in #general with push-to-talk on, sharing as the list window does: the key's three hearers ready. */
  async function talkingWithPushToTalk() {
    const saved = new Map([["linger.voice.pushToTalk", "true"]]);
    vi.stubGlobal("window", { localStorage: { getItem: (key: string) => saved.get(key) ?? null, setItem: () => undefined } });
    const { hub, owner, viewer, core } = await windows();
    const api = fakeOwnerApi(["token-1"]);
    await owner.gateway.connect(api as never);
    const sharing = await owner.share.shareAsOwner(owner.bus, () => new Map([[HOME, api as never]]));
    evening().slice(0, 3).forEach(core);
    const follower = await viewer.mirror.followOwner(viewer.bus);
    await follower.intend({ kind: "voice.join", server: HOME, roomId: "r-general" });
    const gate = () => invoked.filter((call) => call.cmd === "voice_push_to_talk").map((call) => call.args.closed);
    await vi.waitFor(() => expect(gate()).toEqual([true]));
    const talkHeld = () => owner.gateway.serverState(HOME).myVoice?.talkHeld;
    const settled = () => new Promise((settle) => setTimeout(settle, 20));
    return { hub, owner, sharing, follower, gate, talkHeld, settled };
  }

  it("a press heard both in a window and with any app in front opens the microphone once, and either hearing it come up closes it (#500)", async () => {
    const { sharing, follower, gate, talkHeld, settled } = await talkingWithPushToTalk();

    // Linger in front: the chat window and the shell's watcher both hear it.
    await follower.intend({ kind: "voice.talk", down: true });
    sharing.talk(ANYWHERE, "down");
    sharing.talk(OWNER, "down");
    await vi.waitFor(() => expect(talkHeld()).toBe(true));
    await settled();
    expect(gate()).toEqual([true, false]);
    // The watcher hears it come up a moment before the window does: closed once.
    sharing.talk(ANYWHERE, "up");
    await vi.waitFor(() => expect(talkHeld()).toBe(false));
    await follower.intend({ kind: "voice.talk", down: false });
    await settled();
    expect(gate()).toEqual([true, false, true]);
    // And the other way round.
    sharing.talk(ANYWHERE, "down");
    await vi.waitFor(() => expect(gate()).toEqual([true, false, true, false]));
    await follower.intend({ kind: "voice.talk", down: true });
    await follower.intend({ kind: "voice.talk", down: false });
    await vi.waitFor(() => expect(talkHeld()).toBe(false));
    sharing.talk(ANYWHERE, "up");
    await settled();
    expect(gate()).toEqual([true, false, true, false, true]);
    follower.stop();
  });

  it("switching to a game with the key held keeps talking while the shell hears it, and its letting go closes the microphone (#500)", async () => {
    const { hub, owner, sharing, follower, gate, talkHeld, settled } = await talkingWithPushToTalk();

    // Held in the list window, heard anywhere too; then Alt+Tab to the game.
    sharing.talk(OWNER, "down");
    sharing.talk(ANYWHERE, "down");
    await vi.waitFor(() => expect(talkHeld()).toBe(true));
    sharing.talk(OWNER, "away");
    await follower.intend({ kind: "voice.talk", down: false, away: true });
    hub.broadcast(owner.share.CLOSED, "chat");
    await settled();
    expect(talkHeld()).toBe(true);
    expect(gate()).toEqual([true, false]);
    // Let go in the game.
    sharing.talk(ANYWHERE, "up");
    await vi.waitFor(() => expect(talkHeld()).toBe(false));
    expect(gate()).toEqual([true, false, true]);

    // Without the watcher (a Mac, or no desktop shortcut), leaving the window lets go, as before.
    sharing.talk(OWNER, "down");
    await vi.waitFor(() => expect(talkHeld()).toBe(true));
    sharing.talk(OWNER, "away");
    await vi.waitFor(() => expect(talkHeld()).toBe(false));
    follower.stop();
  });

  it("the shell's watcher stopping with the key down closes the microphone, and so does leaving voice; the next call starts closed (#500)", async () => {
    const { owner, sharing, follower, gate, talkHeld, settled } = await talkingWithPushToTalk();

    // The watcher stops or fails while the key is down: it says the key came up.
    sharing.talk(ANYWHERE, "down");
    await vi.waitFor(() => expect(talkHeld()).toBe(true));
    sharing.talk(ANYWHERE, "up");
    await vi.waitFor(() => expect(talkHeld()).toBe(false));

    // Held in a window as you leave voice: the window never hears it come up.
    sharing.talk(OWNER, "down");
    await vi.waitFor(() => expect(talkHeld()).toBe(true));
    await owner.gateway.leaveVoice(HOME, false);
    expect(owner.gateway.serverState(HOME).myVoice).toBeNull();
    await follower.intend({ kind: "voice.join", server: HOME, roomId: "r-general" });
    await vi.waitFor(() => expect(owner.gateway.serverState(HOME).myVoice?.pushToTalk).toBe(true));
    // Nothing from before counts: the watcher starting and stopping again
    // opens nothing, and the next real press opens it.
    sharing.talk(ANYWHERE, "away");
    await settled();
    expect(talkHeld()).toBe(false);
    expect(gate().at(-1)).toBe(true);
    sharing.talk(ANYWHERE, "down");
    await vi.waitFor(() => expect(talkHeld()).toBe(true));
    follower.stop();
  });

  it("muted or deafened, the key heard anywhere opens nothing, and after undeafening it needs a fresh press, as in a window (#500)", async () => {
    const { owner, sharing, follower, gate, talkHeld, settled } = await talkingWithPushToTalk();
    const reported = () => invoked.filter((call) => call.cmd === "voice_controls").map((call) => call.args.controls);

    // Muted: the key's gate may open, but the mute keeps the microphone shut.
    await owner.gateway.setVoiceMuted(HOME, true, false);
    sharing.talk(ANYWHERE, "down");
    await vi.waitFor(() => expect(talkHeld()).toBe(true));
    expect(owner.gateway.serverState(HOME).myVoice?.muted).toBe(true);
    expect(reported().at(-1)).toEqual({ muted: true, deafened: false });
    sharing.talk(ANYWHERE, "up");
    await vi.waitFor(() => expect(talkHeld()).toBe(false));
    await owner.gateway.setVoiceMuted(HOME, false, false);

    // Deafened: the press does nothing at all.
    await owner.gateway.setVoiceDeafened(HOME, true, false);
    const shut = gate().length;
    sharing.talk(ANYWHERE, "down");
    sharing.talk(OWNER, "down");
    await settled();
    expect(talkHeld()).toBe(false);
    expect(gate().length).toBe(shut);
    // Undeafened with the key still down: still closed until it's pressed again.
    await owner.gateway.setVoiceDeafened(HOME, false, false);
    await follower.intend({ kind: "voice.talk", down: true });
    await settled();
    expect(talkHeld()).toBe(false);
    sharing.talk(ANYWHERE, "up");
    sharing.talk(ANYWHERE, "down");
    await vi.waitFor(() => expect(talkHeld()).toBe(true));
    follower.stop();
  });

  it("Settings turning push-to-talk off and on applies to the call at once, and the list window hears the key (#231)", async () => {
    const saved = new Map([["linger.voice.pushToTalk", "true"]]);
    vi.stubGlobal("window", { localStorage: { getItem: (key: string) => saved.get(key) ?? null, setItem: () => undefined } });
    const { owner, viewer, core } = await windows("settings");
    const api = fakeOwnerApi(["token-1"]);
    await owner.gateway.connect(api as never);
    const keys: string[] = [];
    await owner.share.shareAsOwner(owner.bus, () => new Map([[HOME, api as never]]), {
      list: { addServer: () => undefined, setPrefs: () => undefined, talkKey: (code) => keys.push(code) },
    });
    evening().slice(0, 3).forEach(core);
    const follower = await viewer.mirror.followOwner(viewer.bus);
    const gate = () => invoked.filter((call) => call.cmd === "voice_push_to_talk").map((call) => call.args.closed);

    // Out of voice: only the key is passed on; the next join reads the rest.
    await follower.intend({ kind: "voice.pushtotalk", on: true, key: "AltRight" });
    await vi.waitFor(() => expect(keys).toEqual(["AltRight"]));
    expect(gate()).toEqual([]);

    await follower.intend({ kind: "voice.join", server: HOME, roomId: "r-general" });
    await vi.waitFor(() => expect(gate()).toEqual([true]));
    // Off: the microphone opens without rejoining, and every window sees it.
    await follower.intend({ kind: "voice.pushtotalk", on: false, key: "AltRight" });
    await vi.waitFor(() => expect(viewer.gateway.serverState(HOME).myVoice).toMatchObject({ pushToTalk: false, muted: false }));
    expect(gate()).toEqual([true, false]);
    // On again: closed until the key is held.
    await follower.intend({ kind: "voice.pushtotalk", on: true, key: "ControlRight" });
    await vi.waitFor(() => expect(viewer.gateway.serverState(HOME).myVoice?.pushToTalk).toBe(true));
    expect(gate()).toEqual([true, false, true]);
    expect(keys).toEqual(["AltRight", "AltRight", "ControlRight"]);
    await follower.intend({ kind: "voice.talk", down: true });
    await vi.waitFor(() => expect(gate()).toEqual([true, false, true, false]));
    // Never a join again, and never a mute.
    expect(invoked.filter((call) => call.cmd === "voice_join")).toHaveLength(1);
    expect(invoked.filter((call) => call.cmd === "voice_controls").map((call) => call.args.controls)).toEqual([{ muted: false, deafened: false }]);
    follower.stop();
  });

  it("Settings picking other devices applies to the call at once, and outside one waits for the join (#249)", async () => {
    const { owner, viewer, core } = await windows("settings");
    const api = fakeOwnerApi(["token-1"]);
    await owner.gateway.connect(api as never);
    await owner.share.shareAsOwner(owner.bus, () => new Map([[HOME, api as never]]));
    evening().slice(0, 3).forEach(core);
    const follower = await viewer.mirror.followOwner(viewer.bus);
    const chosen = () => invoked.filter((call) => call.cmd === "voice_choose_devices").map((call) => call.args);

    // Out of voice: Settings has saved them, and the next join opens them.
    await follower.intend({ kind: "voice.devices", input: "USB mic", output: null });
    await new Promise((settle) => setTimeout(settle, 20));
    expect(chosen()).toEqual([]);

    await follower.intend({ kind: "voice.join", server: HOME, roomId: "r-general" });
    await vi.waitFor(() => expect(invoked.filter((call) => call.cmd === "voice_join")).toHaveLength(1));
    await follower.intend({ kind: "voice.devices", input: null, output: "Headphones" });
    await vi.waitFor(() => expect(chosen()).toEqual([{ input: null, output: "Headphones" }]));
    // Something that isn't a device name is dropped, not passed on.
    await follower.intend({ kind: "voice.devices", input: 7, output: null } as never);
    await new Promise((settle) => setTimeout(settle, 20));
    expect(chosen()).toHaveLength(1);
    // Never a second join: nobody left the call to change it.
    expect(invoked.filter((call) => call.cmd === "voice_join")).toHaveLength(1);
    follower.stop();
  });

  it("the owner tells the shell the microphone's clean-up as it starts, and again when Settings changes it (#904)", async () => {
    // Somebody who turned levelling off: the shell starts with everything on.
    const saved = new Map([["linger.voice.cleanUp.level", "false"]]);
    vi.stubGlobal("window", { localStorage: { getItem: (key: string) => saved.get(key) ?? null, setItem: () => undefined } });
    const { owner, viewer, core } = await windows("settings");
    const api = fakeOwnerApi(["token-1"]);
    await owner.gateway.connect(api as never);
    await owner.share.shareAsOwner(owner.bus, () => new Map([[HOME, api as never]]));
    evening().slice(0, 3).forEach(core);
    const told = () => invoked.filter((call) => call.cmd === "voice_clean_up").map((call) => call.args.cleanup);
    await vi.waitFor(() => expect(told()).toEqual([{ level: false, noise: true, echo: true }]));

    // Out of voice as well: a voice message's microphone follows it too.
    const follower = await viewer.mirror.followOwner(viewer.bus);
    await follower.intend({ kind: "voice.cleanup", level: true, noise: false, echo: false });
    await vi.waitFor(() =>
      expect(told()).toEqual([
        { level: false, noise: true, echo: true },
        { level: true, noise: false, echo: false },
      ]),
    );
    // Something that isn't a switch is dropped, not passed on.
    await follower.intend({ kind: "voice.cleanup", level: "loud", noise: false, echo: true } as never);
    // So is one from a Settings that knows no echo switch: all three, or nothing.
    await follower.intend({ kind: "voice.cleanup", level: true, noise: false } as never);
    await new Promise((settle) => setTimeout(settle, 20));
    expect(told()).toHaveLength(2);
    follower.stop();
  });

  it("a volume from a conversation's own window is played by the owner, and anything else is dropped (#747)", async () => {
    const { owner, viewer, core } = await windows();
    const api = fakeOwnerApi(["token-1"]);
    await owner.gateway.connect(api as never);
    await owner.share.shareAsOwner(owner.bus, () => new Map([[HOME, api as never]]));
    evening().slice(0, 3).forEach(core);
    const follower = await viewer.mirror.followOwner(viewer.bus);
    const played = () => invoked.filter((call) => call.cmd === "voice_volume").map((call) => call.args);

    await follower.intend({ kind: "voice.join", server: HOME, roomId: "r-general" });
    await vi.waitFor(() => expect(owner.gateway.serverState(HOME).myVoice?.roomId).toBe("r-general"));
    const me = owner.gateway.serverState(HOME).sessionId;
    core({ s: 4, op: "voice.state", d: { room_id: "r-general", peers: [{ session_id: me ?? "", user_id: "u-matt", forwarded: true }, { session_id: "s-eli", user_id: "u-eli", forwarded: true }] } } as ServerFrame);
    await vi.waitFor(() => expect(owner.gateway.serverState(HOME).myVoice?.volumes["s-eli"]).toBe(1));
    invoked.length = 0;

    await follower.intend({ kind: "voice.volume", server: HOME, user: "u-eli", volume: 0.4 });
    await vi.waitFor(() => expect(played()).toEqual([{ baseUrl: HOME, peer: "s-eli", volume: 0.4 }]));
    // The window that asked hears the new level as the owner keeps it.
    await vi.waitFor(() => expect(viewer.gateway.serverState(HOME).myVoice?.volumes["s-eli"]).toBe(0.4));
    // Not a number, not a level, or a server you aren't on: dropped. (Joining
    // may play the saved level again; it's never anything but 0.4.)
    await follower.intend({ kind: "voice.volume", server: HOME, user: "u-eli", volume: "loud" } as never);
    await follower.intend({ kind: "voice.volume", server: HOME, user: "u-eli", volume: Number.NaN });
    await follower.intend({ kind: "voice.volume", server: "https://elsewhere.example", user: "u-eli", volume: 0.1 });
    await new Promise((settle) => setTimeout(settle, 20));
    expect(played().every((call) => call.baseUrl === HOME && call.peer === "s-eli" && call.volume === 0.4)).toBe(true);
    follower.stop();
  });

  it("a server that isn't answering holds up neither the other servers nor the window", async () => {
    const { owner, viewer, core } = await windows();
    const AWAY = "https://away.example";
    const home = fakeOwnerApi(["token-1"]);
    // Its token has run out and renewing it never comes back.
    const away = {
      ...fakeOwnerApi([]),
      baseUrl: AWAY,
      accessToken: vi.fn(() => new Promise<never>(() => undefined)),
      heldToken: () => ({ token: "away-held", expiresAt: Date.now() - 1_000 }),
    };
    await owner.gateway.connect(home as never);
    await owner.share.shareAsOwner(
      owner.bus,
      () =>
        new Map([
          [HOME, home as never],
          [AWAY, away as never],
        ]),
    );
    evening().slice(0, 3).forEach(core);
    vi.useRealTimers();
    const opened = Date.now();
    const follower = await viewer.mirror.followOwner(viewer.bus);
    // It waited for the renewal only so long, and got both servers.
    expect(Date.now() - opened).toBeLessThan(owner.share.LEND_WAIT_MS + 1_000);
    await expect(follower.apis.get(HOME)?.accessToken()).resolves.toMatchObject({ token: "token-1" });
    expect(follower.apis.get(AWAY)?.heldToken()).toMatchObject({ token: "away-held" });
    expect(viewer.gateway.serverState(HOME).me?.id).toBe("u-matt");
    follower.stop();
  }, 6_000);

  it("a list window that can't answer says so at once, rather than leaving the window to time out", async () => {
    const { hub } = await windows();
    const { answer } = await import("./bus");
    await answer(hub.bus("main"), "next:test", async () => {
      throw new Error("the keyring is locked");
    });
    vi.useRealTimers();
    const asked = Date.now();
    await expect(ask(hub.bus("chat-2"), "main", "next:test", {})).rejects.toThrow("main couldn't answer next:test: the keyring is locked");
    expect(Date.now() - asked).toBeLessThan(1_000);
  });

  it("gives up clearly when there is no owner to answer", async () => {
    const { viewer } = await windows();
    vi.useRealTimers();
    await expect(
      Promise.race([
        viewer.mirror.followOwner(viewer.bus),
        new Promise((_, reject) => setTimeout(() => reject(new Error("the viewer hung instead of giving up")), 5_500)),
      ]),
    ).rejects.toThrow("no answer to next:snapshot from main");
  }, 8_000);
});
