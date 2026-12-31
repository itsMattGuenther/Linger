/**
 * The store holds one server's world per server, and does not mix them up.
 *
 * This is the part of T-412 that would fail silently. Two servers have their
 * own rooms, their own people and their own read markers, and every one of
 * those is keyed by an id that means nothing on the other server. A frame
 * folded into the wrong snapshot would look like a room appearing out of
 * nowhere — no error, no failing request, just the wrong thing on screen.
 *
 * The Tauri core is mocked down to what this file actually talks to: the two
 * events it listens for, and the commands it sends. That is enough to push
 * frames at one server and prove the other never saw them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CustomEmoji } from "../generated/CustomEmoji";
import type { Message } from "../generated/Message";
import type { ReadyData } from "../generated/ReadyData";
import type { Room } from "../generated/Room";
import type { ServerFrame } from "../generated/ServerFrame";
import type { User } from "../generated/User";
import { ApiError, AuthedApi, TransportError } from "./api";
import type { Linked } from "./gateway";

/** Every command the store sent down to the core, in order. */
const invoked: { cmd: string; args: Record<string, unknown> }[] = [];

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: async (cmd: string, args: Record<string, unknown>): Promise<boolean> => {
    invoked.push({ cmd, args });
    return true;
  },
}));

type Handler = (event: { payload: unknown }) => void;
const handlers = new Map<string, Handler>();

vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, handler: Handler): Promise<() => void> => {
    handlers.set(name, handler);
    return () => handlers.delete(name);
  },
}));

// The notifier reaches for a notification plugin and a markdown parser, and
// neither has anything to do with which snapshot a frame lands in.
vi.mock("./notify", () => ({ considerFrame: () => undefined }));

// The sound player reaches for an `AudioContext` that a test runner does not
// have. Whether a knock makes a noise is `sound.test.ts`'s question; this file
// is about where the card ends up.
vi.mock("./sound", () => ({ playKnock: () => false, playSound: () => false }));

const {
  connect,
  disconnect,
  dismissKnock,
  hasNewActivity,
  loadBlocks,
  loadReports,
  KNOCK_TTL_MS,
  MAX_KNOCK_CARDS,
  leaveWindow,
  letGoOfMissed,
  missedIn,
  onStateChange,
  loadNewer,
  loadNotifyRules,
  loadOlder,
  loadReadMarkers,
  flushReadMarkers,
  lookUpLinked,
  openLinked,
  adopt,
  snapshotOf,
  markRead,
  openAround,
  openRoom,
  reactTo,
  releaseOtherRooms,
  send,
  sendMessage,
  serverState,
  setBlocked,
  trimHistory,
} = await import("./gateway");

const HOME = "https://home.example";
const WORK = "https://work.example";

/**
 * Just enough of an `AuthedApi` for the store: the URL it is filed under, and
 * a token to hand the core. Nothing here makes an HTTP request.
 */
function fakeApi(baseUrl: string, get?: (path: string) => unknown): AuthedApi {
  const stub = {
    baseUrl,
    accessToken: async () => ({ token: `token-${baseUrl}`, expiresAt: 0 }),
    // Only the history tests hand one of these in. Everything else in the
    // store talks to the core, not to HTTP.
    get: async (path: string) => {
      if (!get) throw new Error(`unexpected GET ${path}`);
      return get(path);
    },
  };
  // The store only ever touches those few members; the cast is confined to
  // this helper rather than spread through the tests.
  return stub as unknown as AuthedApi;
}

/**
 * A message id that sorts like a real one. Message ids are UUIDv7 and the
 * store compares them as strings, so a zero-padded counter behaves the same
 * way: `id(9) < id(10)`.
 */
function id(at: number): string {
  return `m${String(at).padStart(6, "0")}`;
}

function message(at: number): Message {
  return {
    id: id(at),
    room_id: "r-garage",
    author_id: "u-matt",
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

/** Newest-first, the way every page from this endpoint arrives. */
function pageOf(from: number, to: number): Message[] {
  const out: Message[] = [];
  for (let at = to; at >= from; at -= 1) out.push(message(at));
  return out;
}

function person(id: string, name: string): User {
  return {
    id,
    username: name,
    display_name: name,
    is_host: false,
    is_cohost: false,
    style: {
      font_key: "inter",
      weight: 400,
      italic: false,
      fill: { kind: "solid", color: "azure" },
      effect: "none",
      msg_font_key: null,
    },
    status: null,
    entrance_sound: null,
    last_seen_at: null,
  };
}

function dm(id: string, members: string[], lastMessageId: string | null = null): Room {
  return {
    id,
    slug: `dm-${id}`,
    name: `dm-${id}`,
    topic: null,
    kind: "dm",
    member_ids: members,
    position: 0,
    archived_at: null,
    last_message_id: lastMessageId,
  };
}

function room(id: string, slug: string, lastMessageId: string | null): Room {
  return {
    id,
    slug,
    name: slug,
    topic: null,
    kind: "room",
    member_ids: null,
    position: 0,
    archived_at: null,
    last_message_id: lastMessageId,
  };
}

function ready(data: Partial<ReadyData> & { user: User }): ServerFrame {
  return {
    s: 1,
    op: "ready",
    d: {
      session_id: "session",
      users: [data.user],
      rooms: [],
      dms: [],
      presence: [],
      ...data,
    },
  };
}

/** Push one frame up from the core, as if it had arrived on that server. */
function arrive(server: string, frame: ServerFrame): void {
  handlers.get("gateway:frame")?.({ payload: { server, frame } });
}

function statusOf(server: string, status: unknown): void {
  handlers.get("gateway:status")?.({ payload: { server, status } });
}

describe("what's fetched alongside a connection that's opening", () => {
  beforeEach(async () => {
    await disconnect(HOME);
  });

  // A server on the same machine (the phone app against a local server)
  // answers before the connection has opened, and opening starts the
  // server's state afresh. The answer was dropped, and a conversation then
  // waited for read positions that never came.
  it("keeps read positions that came back before the connection opened", async () => {
    const api = fakeApi(HOME, () => ({ "r-garage": id(7) }));
    const loading = loadReadMarkers(api);
    await Promise.all([loading, connect(api)]);
    expect(serverState(HOME).readLoaded).toBe(true);
    expect(serverState(HOME).read["r-garage"]).toBe(id(7));
  });

  it("keeps notification rules that came back before the connection opened", async () => {
    const rule = { target_user_id: "u-callie", room_id: null };
    const api = fakeApi(HOME, () => [rule]);
    const loading = loadNotifyRules(api);
    await Promise.all([loading, connect(api)]);
    expect(serverState(HOME).notifyRules).toEqual([rule]);
  });

  it("still drops them for a server signed out of meanwhile", async () => {
    const api = fakeApi(HOME, () => ({ "r-garage": id(7) }));
    await connect(api);
    const loading = loadReadMarkers(api);
    await Promise.all([loading, disconnect(HOME)]);
    expect(serverState(HOME).readLoaded).toBe(false);
  });
});

describe("read positions (#453, #454)", () => {
  const matt = person("u-matt", "Matt");

  beforeEach(async () => {
    await disconnect(HOME);
    vi.useRealTimers();
  });

  /** An API whose `GET /read` answers from `answers` in turn: a value, or an `Error` to fail with. */
  function readApi(answers: unknown[], puts: { path: string; body: unknown }[] = []): AuthedApi {
    let asked = 0;
    const stub = {
      baseUrl: HOME,
      accessToken: async () => ({ token: "token", expiresAt: 0 }),
      get: async (path: string) => {
        if (path !== "/read") throw new Error(`unexpected GET ${path}`);
        const answer = answers[Math.min(asked, answers.length - 1)];
        asked += 1;
        if (answer instanceof Error) throw answer;
        return answer;
      },
      put: async (path: string, body: unknown) => {
        puts.push({ path, body });
      },
    };
    return stub as unknown as AuthedApi;
  }

  it("keeps the later of the server's position and this device's, room by room", async () => {
    const api = readApi([{ "r-garage": id(9), "r-porch": id(3) }]);
    await connect(api);
    arrive(HOME, ready({ user: matt, rooms: [room("r-garage", "garage", id(9)), room("r-porch", "porch", id(5))] }));
    // Said here, so read here; the server hears of r-porch's from the post itself.
    arrive(HOME, { s: 2, op: "message.create", d: { ...message(4), room_id: "r-garage" } });
    arrive(HOME, { s: 3, op: "message.create", d: { ...message(5), room_id: "r-porch" } });

    await loadReadMarkers(api);

    // Read on another device up to 9: this device's 4 is behind it.
    expect(serverState(HOME).read["r-garage"]).toBe(id(9));
    expect(hasNewActivity(serverState(HOME), "r-garage")).toBe(false);
    // This device is ahead of what the server answered.
    expect(serverState(HOME).read["r-porch"]).toBe(id(5));
  });

  // #647: read on the phone, and a computer that stayed connected never
  // asked again, so it went on showing it all as new.
  it("a place moved on another device stops it looking new here, and never moves back", async () => {
    await connect(fakeApi(HOME));
    arrive(HOME, ready({ user: matt, rooms: [room("r-garage", "garage", id(9))], dms: [dm("d1", ["u-matt", "u-callie"], id(6))] }));
    expect(hasNewActivity(serverState(HOME), "r-garage")).toBe(true);
    expect(hasNewActivity(serverState(HOME), "d1")).toBe(true);

    arrive(HOME, { s: 2, op: "read.update", d: { room_id: "r-garage", last_read_id: id(9) } });
    arrive(HOME, { s: 3, op: "read.update", d: { room_id: "d1", last_read_id: id(6) } });
    expect(hasNewActivity(serverState(HOME), "r-garage")).toBe(false);
    expect(hasNewActivity(serverState(HOME), "d1")).toBe(false);

    // Behind what this copy holds, it changes nothing.
    arrive(HOME, { s: 4, op: "read.update", d: { room_id: "r-garage", last_read_id: id(4) } });
    expect(serverState(HOME).read["r-garage"]).toBe(id(9));
  });

  it("asks again when the answer doesn't come, rather than leaving every room looking new", async () => {
    vi.useFakeTimers();
    const api = readApi([new Error("network blocked"), { "r-garage": id(9) }]);
    await connect(api);
    arrive(HOME, ready({ user: matt, rooms: [room("r-garage", "garage", id(9))] }));

    const loading = loadReadMarkers(api);
    await vi.advanceTimersByTimeAsync(0);
    // A room can be opened meanwhile.
    expect(serverState(HOME).readLoaded).toBe(true);
    expect(hasNewActivity(serverState(HOME), "r-garage")).toBe(true);

    await vi.advanceTimersByTimeAsync(2_000);
    await loading;
    expect(hasNewActivity(serverState(HOME), "r-garage")).toBe(false);
  });

  it("stops asking for a server signed out of", async () => {
    vi.useFakeTimers();
    let asked = 0;
    const api = fakeApi(HOME, () => {
      asked += 1;
      throw new Error("down");
    });
    await connect(api);
    const loading = loadReadMarkers(api);
    await vi.advanceTimersByTimeAsync(0);
    await disconnect(HOME);
    await vi.advanceTimersByTimeAsync(60_000);
    await loading;
    expect(asked).toBe(1);
  });

  it("sends a position still waiting out its five seconds the moment it's asked to", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", globalThis);
    try {
      const puts: { path: string; body: unknown }[] = [];
      const api = readApi([{}], puts);
      await connect(api);
      markRead(api, "r-garage", id(1));
      markRead(api, "r-garage", id(2));
      expect(puts.map((put) => put.body)).toEqual([{ last_read_id: id(1) }]);

      // The phone app leaving the screen: Android stops its timers soon after.
      flushReadMarkers();
      expect(puts.map((put) => put.body)).toEqual([{ last_read_id: id(1) }, { last_read_id: id(2) }]);
      // And it isn't sent twice.
      await vi.advanceTimersByTimeAsync(10_000);
      expect(puts).toHaveLength(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("the gateway store, with two servers", () => {
  beforeEach(async () => {
    await Promise.all([disconnect(HOME), disconnect(WORK)]);
    invoked.length = 0;
  });

  it("dials each server by name", async () => {
    await connect(fakeApi(HOME));
    await connect(fakeApi(WORK));
    const dialled = invoked.filter((call) => call.cmd === "gateway_connect");
    expect(dialled.map((call) => call.args.baseUrl)).toEqual([HOME, WORK]);
  });

  it("folds a frame into the server it came from and no other", async () => {
    await connect(fakeApi(HOME));
    await connect(fakeApi(WORK));

    const matt = person("u-matt", "Matt");
    arrive(HOME, ready({ user: matt, rooms: [room("r-garage", "garage", null)] }));

    expect(serverState(HOME).rooms.map((r) => r.slug)).toEqual(["garage"]);
    expect(serverState(HOME).me?.display_name).toBe("Matt");
    // Work heard nothing, so it still has nothing.
    expect(serverState(WORK).rooms).toEqual([]);
    expect(serverState(WORK).me).toBeNull();
  });

  it("keeps two servers' connection states apart", async () => {
    await connect(fakeApi(HOME));
    await connect(fakeApi(WORK));

    statusOf(HOME, { kind: "ready", latency_ms: 12 });
    statusOf(WORK, { kind: "waiting", retry_in_ms: 4000, reason: "refused" });

    expect(serverState(HOME).status).toEqual({ kind: "ready", latency_ms: 12 });
    expect(serverState(WORK).status.kind).toBe("waiting");
  });

  it("marks a server that is holding something you have not read", async () => {
    await connect(fakeApi(HOME));
    await connect(fakeApi(WORK));

    const matt = person("u-matt", "Matt");
    arrive(HOME, ready({ user: matt, rooms: [room("r-garage", "garage", "m-9")] }));
    arrive(WORK, ready({ user: matt, rooms: [room("r-standup", "standup", null)] }));

    // A room with a newest message and no read marker is a room with something
    // in it. Still a boolean — nothing here counts anything.
    expect(hasNewActivity(serverState(HOME), "r-garage")).toBe(true);
    // An empty room is not "something new" on the other server.
    expect(hasNewActivity(serverState(WORK), "r-standup")).toBe(false);
  });

  it("sends a frame to the server it was meant for", async () => {
    await connect(fakeApi(HOME));
    await connect(fakeApi(WORK));
    invoked.length = 0;

    await send(WORK, { op: "typing.start", d: { room_id: "r-standup" } });

    const sends = invoked.filter((call) => call.cmd === "gateway_send");
    expect(sends).toHaveLength(1);
    expect(sends[0]?.args.baseUrl).toBe(WORK);
  });

  it("signing out of one server leaves the other exactly where it was", async () => {
    await connect(fakeApi(HOME));
    await connect(fakeApi(WORK));
    const matt = person("u-matt", "Matt");
    arrive(HOME, ready({ user: matt, rooms: [room("r-garage", "garage", null)] }));
    arrive(WORK, ready({ user: matt, rooms: [room("r-standup", "standup", null)] }));

    // Connecting closes whatever that URL had before, so only what happens
    // from here counts as the sign-out.
    invoked.length = 0;
    await disconnect(HOME);

    expect(serverState(HOME).rooms).toEqual([]);
    expect(serverState(HOME).me).toBeNull();
    expect(serverState(WORK).rooms.map((r) => r.slug)).toEqual(["standup"]);
    // And only that server's socket was told to close.
    const closed = invoked.filter((call) => call.cmd === "gateway_disconnect");
    expect(closed.map((call) => call.args.baseUrl)).toEqual([HOME]);
  });

  it("still hears the server that is left after the other one goes", async () => {
    await connect(fakeApi(HOME));
    await connect(fakeApi(WORK));
    await disconnect(HOME);

    const matt = person("u-matt", "Matt");
    arrive(WORK, ready({ user: matt, rooms: [room("r-standup", "standup", null)] }));

    expect(serverState(WORK).rooms.map((r) => r.slug)).toEqual(["standup"]);
  });

  it("survives an effect that connects, disconnects and reconnects at once", async () => {
    // React's StrictMode double-invoke, exactly: create, destroy, create, with
    // nothing awaited in between. This left a live socket in the core with no
    // listener in the WebView — the app said `ready` and then never applied
    // another frame. It was sighted once under T-410 and reproduced under
    // T-412 with two servers signed in.
    const api = fakeApi(HOME);
    await Promise.all([connect(api), disconnect(HOME), connect(api)]);

    const dialling = invoked.filter(
      (call) => call.cmd === "gateway_connect" || call.cmd === "gateway_disconnect",
    );
    expect(dialling.at(-1)?.cmd).toBe("gateway_connect");

    // And the listener still routes, which is the half that used to go quiet.
    const matt = person("u-matt", "Matt");
    arrive(HOME, ready({ user: matt, rooms: [room("r-garage", "garage", null)] }));
    expect(serverState(HOME).rooms.map((r) => r.slug)).toEqual(["garage"]);
  });

  it("ends where the last call asked, not where the slowest one did", async () => {
    // Signing out while the connect is still dialling. Unserialized, the
    // half-finished connect lands *after* the disconnect and quietly signs you
    // back in — a socket nobody asked for, on an account that just left.
    const api = fakeApi(HOME);
    const opening = connect(api);
    await disconnect(HOME);
    await opening;

    expect(invoked.filter((call) => call.cmd === "gateway_connect")).not.toHaveLength(0);
    const dialling = invoked.filter(
      (call) => call.cmd === "gateway_connect" || call.cmd === "gateway_disconnect",
    );
    expect(dialling.at(-1)?.cmd).toBe("gateway_disconnect");

    // Nothing is following it, so its frames go nowhere.
    const matt = person("u-matt", "Matt");
    arrive(HOME, ready({ user: matt, rooms: [room("r-garage", "garage", null)] }));
    expect(serverState(HOME).rooms).toEqual([]);
  });

  it("takes a removed member off the roster and leaves the other server alone", async () => {
    // T-413. The card has to go without a reload, and it has to go on this
    // server only — a user id means nothing next to the server it came from.
    await connect(fakeApi(HOME));
    await connect(fakeApi(WORK));
    const matt = person("u-matt", "Matt");
    const callie = person("u-callie", "Callie");

    arrive(HOME, ready({ user: matt, users: [matt, callie] }));
    arrive(WORK, ready({ user: matt, users: [matt, callie] }));
    arrive(HOME, {
      s: 2,
      op: "presence.update",
      d: {
        user_id: callie.id,
        state: "around",
        room_id: null,
        away_message: null,
      },
    });

    arrive(HOME, { s: 3, op: "user.remove", d: { user_id: callie.id } });

    expect(serverState(HOME).users.map((person) => person.id)).toEqual([matt.id]);
    expect(serverState(HOME).presence).toEqual([]);
    expect(serverState(WORK).users.map((person) => person.id)).toEqual([matt.id, callie.id]);

    // And letting them back in is the same frame a rename arrives on: the fold
    // appends when the id is unknown, so the card grows back on its own.
    arrive(HOME, { s: 4, op: "user.update", d: callie });
    expect(serverState(HOME).users.map((person) => person.id)).toEqual([matt.id, callie.id]);
  });

  it("knows whether a server takes a DM with yourself, and never calls that one new (#1129)", async () => {
    await connect(fakeApi(HOME));
    const own = { ...dm("d-me", ["u-matt"], id(6)), yourself: true };
    const matt = person("u-matt", "Matt");
    arrive(HOME, ready({ user: matt, dms: [own], self_dm: true }));
    expect(serverState(HOME).selfDm).toBe(true);
    // Sent from another device, and never opened on this one.
    expect(hasNewActivity(serverState(HOME), "d-me")).toBe(false);
    arrive(HOME, ready({ user: matt }));
    expect(serverState(HOME).selfDm).toBe(false);
  });

  it("remembers who deleted their account, from ready and as it happens (#650)", async () => {
    await connect(fakeApi(HOME));
    const matt = person("u-matt", "Matt");
    const callie = person("u-callie", "Callie");

    // A server from before deletion says nothing, and can't delete.
    arrive(HOME, ready({ user: matt, users: [matt, callie] }));
    expect(serverState(HOME).deletedUsers).toEqual([]);
    expect(serverState(HOME).accountDeletion).toBe(false);

    arrive(HOME, ready({ user: matt, users: [matt, callie], deleted_users: ["u-gone"] }));
    expect(serverState(HOME).deletedUsers).toEqual(["u-gone"]);
    expect(serverState(HOME).accountDeletion).toBe(true);

    // A removal isn't a deletion: off the roster, and nothing else.
    arrive(HOME, { s: 2, op: "user.remove", d: { user_id: callie.id } });
    expect(serverState(HOME).deletedUsers).toEqual(["u-gone"]);

    // The host deletes somebody they'd removed: not on the roster, so only
    // the label changes. Twice is once.
    arrive(HOME, { s: 3, op: "user.remove", d: { user_id: callie.id, deleted: true } });
    arrive(HOME, { s: 4, op: "user.remove", d: { user_id: callie.id, deleted: true } });
    expect(serverState(HOME).deletedUsers).toEqual(["u-gone", callie.id]);
    expect(serverState(HOME).users.map((one) => one.id)).toEqual([matt.id]);
  });

  it("drops frames for a server nobody is following", async () => {
    await connect(fakeApi(HOME));
    const matt = person("u-matt", "Matt");

    arrive(WORK, ready({ user: matt, rooms: [room("r-standup", "standup", null)] }));

    expect(serverState(WORK).rooms).toEqual([]);
  });
});

/**
 * Knocks (SPEC §4.9, T-1102).
 *
 * The store is the only place a knock exists — nothing is written down at
 * either end — so these are the tests that prove it arrives, that it can be
 * taken away, and above all that it does not stay.
 */
describe("knocks", () => {
  const matt = person("u-matt", "Matt");
  const callie = person("u-callie", "Callie");

  beforeEach(async () => {
    await Promise.all([disconnect(HOME), disconnect(WORK)]);
    invoked.length = 0;
  });

  it("holds a knock on the server it came from, and names who knocked", async () => {
    await connect(fakeApi(HOME));
    await connect(fakeApi(WORK));
    arrive(HOME, ready({ user: matt, users: [matt, callie] }));

    arrive(HOME, { s: 2, op: "knock", d: { from_user_id: callie.id } });

    expect(serverState(HOME).knocks.map((knock) => knock.from)).toEqual([callie.id]);
    expect(serverState(WORK).knocks).toEqual([]);
  });

  it("a second knock from the same person takes the first one's place, as a fresh card (#512)", async () => {
    await connect(fakeApi(HOME));
    arrive(HOME, ready({ user: matt, users: [matt, callie] }));

    arrive(HOME, { s: 2, op: "knock", d: { from_user_id: callie.id } });
    const [first] = serverState(HOME).knocks;
    arrive(HOME, { s: 3, op: "knock", d: { from_user_id: callie.id } });

    const held = serverState(HOME).knocks;
    expect(held).toHaveLength(1);
    // A new id, so the card is drawn again and its eight seconds start over:
    // the second knock is seen, not swallowed.
    expect(held[0]?.id).not.toBe(first?.id);
    expect(held[0]?.from).toBe(callie.id);
  });

  it("holds the newest few knocks, not forty (#512)", async () => {
    await connect(fakeApi(HOME));
    const crowd = Array.from({ length: 40 }, (_, n) => person(`u-k${n}`, `Knocker ${n}`));
    arrive(HOME, ready({ user: matt, users: [matt, ...crowd] }));

    crowd.forEach((knocker, n) => arrive(HOME, { s: n + 2, op: "knock", d: { from_user_id: knocker.id } }));

    expect(serverState(HOME).knocks.map((knock) => knock.from)).toEqual(crowd.slice(-MAX_KNOCK_CARDS).map((knocker) => knocker.id));
  });

  it("takes one away when its card is done, and leaves nothing behind", async () => {
    await connect(fakeApi(HOME));
    arrive(HOME, ready({ user: matt, users: [matt, callie] }));
    arrive(HOME, { s: 2, op: "knock", d: { from_user_id: callie.id } });

    const [knock] = serverState(HOME).knocks;
    expect(knock).toBeDefined();
    dismissKnock(HOME, knock?.id ?? "");

    expect(serverState(HOME).knocks).toEqual([]);
  });

  it("drops a knock that is already older than its card's life", async () => {
    await connect(fakeApi(HOME));
    arrive(HOME, ready({ user: matt, users: [matt, callie] }));

    arrive(HOME, { s: 2, op: "knock", d: { from_user_id: callie.id } });
    // A window that was asleep, or a card whose timer never ran: the stale one
    // must not still be there when the next knock arrives.
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + KNOCK_TTL_MS + 1);
    arrive(HOME, { s: 3, op: "knock", d: { from_user_id: matt.id } });
    vi.useRealTimers();

    expect(serverState(HOME).knocks.map((knock) => knock.from)).toEqual([matt.id]);
  });

  it("forgets knocks when the session starts over", async () => {
    await connect(fakeApi(HOME));
    arrive(HOME, ready({ user: matt, users: [matt, callie] }));
    arrive(HOME, { s: 2, op: "knock", d: { from_user_id: callie.id } });

    // A fresh `ready` is a new session. A tap on the shoulder from before the
    // reconnect means nothing now.
    arrive(HOME, ready({ user: matt, users: [matt, callie] }));

    expect(serverState(HOME).knocks).toEqual([]);
  });
});

/**
 * A room opened *at* an old message (SPEC §4.12, T-1203).
 *
 * This is the half of search that can go wrong silently. A window six months
 * back is not the newest page, and every live message that arrives while it is
 * open would, if folded in, sit next to a message from months earlier with
 * nothing between them and nothing to say so. A gap you cannot see is worse
 * than a message that arrives a moment later, so the frames are dropped and
 * reading forwards picks them up.
 *
 * There are 10,000 messages in the fake room, numbered 1 (oldest) to 10,000,
 * which is the size the acceptance criterion names.
 */
describe("a room opened on a search hit", () => {
  const NEWEST = 10_000;
  /** Where the hit is: far from both ends, the case paging cannot reach. */
  const HIT = 1_800;

  /** The room, answering `before` / `around` the way the server does. */
  function history(): (path: string) => Message[] {
    return (path: string) => {
      const url = new URL(`https://x${path}`);
      const limit = Number(url.searchParams.get("limit") ?? "50");
      const around = url.searchParams.get("around");
      if (around !== null) {
        const at = Number(around.slice(1));
        const older = Math.ceil(limit / 2);
        const newer = Math.floor(limit / 2);
        // Each half capped on its own, neither borrowing from the other —
        // which is what makes a short half a real edge (PROTOCOL §4).
        return pageOf(Math.max(1, at - older + 1), Math.min(NEWEST, at + newer));
      }
      const before = url.searchParams.get("before");
      const top = before === null ? NEWEST : Number(before.slice(1)) - 1;
      return pageOf(Math.max(1, top - limit + 1), top);
    };
  }

  beforeEach(async () => {
    await disconnect(HOME);
    invoked.length = 0;
  });

  it("lands on the message and knows it is not at the newest", async () => {
    const api = fakeApi(HOME, history());
    await connect(api);
    arrive(HOME, ready({ user: person("u-matt", "Matt") }));

    await openRoom(api, "r-garage");
    // Opened the ordinary way: the newest page, attached to the live socket.
    expect(serverState(HOME).streams["r-garage"]?.atEnd).toBe(true);

    await openAround(api, "r-garage", id(HIT));
    const stream = serverState(HOME).streams["r-garage"];
    // The hit is here, in one request rather than eighty.
    expect(stream?.messages.some((held) => held.id === id(HIT))).toBe(true);
    // And the newest page it replaced is gone, rather than joined onto it.
    expect(stream?.messages.some((held) => held.id === id(NEWEST))).toBe(false);
    expect(stream?.atEnd).toBe(false);
    expect(stream?.atStart).toBe(false);
    // Oldest first, with no gaps: consecutive ids all the way across.
    const ids = (stream?.messages ?? []).map((held) => held.id);
    expect(ids).toEqual([...ids].sort());
  });

  it("drops a live message rather than leaving a hole in the window", async () => {
    const api = fakeApi(HOME, history());
    await connect(api);
    arrive(HOME, ready({ user: person("u-matt", "Matt") }));
    await openAround(api, "r-garage", id(HIT));

    const fresh = message(NEWEST + 1);
    arrive(HOME, { s: 2, op: "message.create", d: fresh } as ServerFrame);

    const stream = serverState(HOME).streams["r-garage"];
    expect(stream?.messages.some((held) => held.id === fresh.id)).toBe(false);
    // But the room still counts as holding something new, because it does —
    // that is tracked beside the history for exactly this reason.
    expect(serverState(HOME).newest["r-garage"]).toBe(fresh.id);
  });

  it("still applies an edit to a message the window holds", async () => {
    const api = fakeApi(HOME, history());
    await connect(api);
    arrive(HOME, ready({ user: person("u-matt", "Matt") }));
    await openAround(api, "r-garage", id(HIT));

    const edited = { ...message(HIT), body: "edited", edited_at: 1 };
    arrive(HOME, { s: 2, op: "message.update", d: edited } as ServerFrame);

    const held = serverState(HOME).streams["r-garage"]?.messages.find(
      (one) => one.id === id(HIT),
    );
    expect(held?.body).toBe("edited");
  });

  it("reads forwards out of the window without skipping anything", async () => {
    const api = fakeApi(HOME, history());
    await connect(api);
    arrive(HOME, ready({ user: person("u-matt", "Matt") }));
    await openAround(api, "r-garage", id(HIT));

    const before = serverState(HOME).streams["r-garage"];
    const wasNewest = before?.messages[before.messages.length - 1]?.id;

    await loadNewer(api, "r-garage");
    const after = serverState(HOME).streams["r-garage"];
    const ids = (after?.messages ?? []).map((held) => held.id);

    // It moved forwards, it is still in order, and it is still contiguous —
    // no id from the old end is missing and none was skipped past.
    expect((ids[ids.length - 1] ?? "") > (wasNewest ?? "")).toBe(true);
    expect(ids).toEqual([...ids].sort());
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain(wasNewest);
    expect(after?.atEnd).toBe(false);
  });

  it("becomes whole again at the end of the room", async () => {
    const api = fakeApi(HOME, history());
    await connect(api);
    arrive(HOME, ready({ user: person("u-matt", "Matt") }));
    // A hit near the newest message: one read forwards reaches the end.
    await openAround(api, "r-garage", id(NEWEST - 10));

    expect(serverState(HOME).streams["r-garage"]?.atEnd).toBe(true);
    // Which means live frames land again.
    const fresh = message(NEWEST + 1);
    arrive(HOME, { s: 2, op: "message.create", d: fresh } as ServerFrame);
    expect(
      serverState(HOME).streams["r-garage"]?.messages.some((held) => held.id === fresh.id),
    ).toBe(true);
  });

  it("goes back to the newest when asked", async () => {
    const api = fakeApi(HOME, history());
    await connect(api);
    arrive(HOME, ready({ user: person("u-matt", "Matt") }));
    await openAround(api, "r-garage", id(HIT));

    await leaveWindow(api, "r-garage");
    const stream = serverState(HOME).streams["r-garage"];
    expect(stream?.atEnd).toBe(true);
    expect(stream?.messages.some((held) => held.id === id(NEWEST))).toBe(true);
    expect(stream?.messages.some((held) => held.id === id(HIT))).toBe(false);
  });

  /** A server that can't answer for the history around a message, but can for the newest page. */
  function refusing(): AuthedApi {
    const room = history();
    return fakeApi(HOME, (path: string) => {
      if (path.includes("around=")) throw new Error("the server couldn't answer");
      return room(path);
    });
  }

  it("marks the newest page it falls back to, from the moment it opens, when the history around the message can't be had (#1006)", async () => {
    // The newest page waits until the test lets it come.
    const room = history();
    let newest: (() => void) | null = null;
    const api = fakeApi(HOME, (path: string) => {
      if (path.includes("around=")) throw new Error("the server couldn't answer");
      return new Promise<Message[]>((resolve) => {
        newest = () => resolve(room(path));
      });
    });
    await connect(api);
    arrive(HOME, ready({ user: person("u-matt", "Matt") }));

    const landing = openAround(api, "r-garage", id(HIT), () => true);
    await vi.waitFor(() => expect(newest).not.toBeNull());
    // Before the newest page is in: with the server out of reach, its tries
    // would take most of a minute.
    expect(serverState(HOME).streams["r-garage"]?.loaded).toBe(false);
    expect(serverState(HOME).streams["r-garage"]?.missed).toBe(id(HIT));
    expect(missedIn(serverState(HOME), "r-garage")).toBe(true);
    newest!();
    await landing;
    const stream = serverState(HOME).streams["r-garage"];
    expect(stream?.atEnd).toBe(true);
    expect(stream?.messages.at(-1)?.id).toBe(id(NEWEST));
    expect(missedIn(serverState(HOME), "r-garage")).toBe(true);

    // Let go of (the person left, asked for another message or said
    // something there), it says nothing more, and the page stays.
    letGoOfMissed(HOME, "r-garage");
    expect(missedIn(serverState(HOME), "r-garage")).toBe(false);
    expect(serverState(HOME).streams["r-garage"]?.messages.at(-1)?.id).toBe(id(NEWEST));
  });

  it("marks nothing for an opening nobody jumped with, a jump whose tab moved on, or a server that answers (#1006)", async () => {
    const api = refusing();
    await connect(api);
    arrive(HOME, ready({ user: person("u-matt", "Matt") }));
    // Your place in a room or a post (`visit.ts`): not a jump anybody asked for.
    await openAround(api, "r-garage", id(HIT));
    expect(serverState(HOME).streams["r-garage"]?.missed).toBeNull();
    expect(serverState(HOME).streams["r-garage"]?.atEnd).toBe(true);
    // A jump the tab has moved on from since.
    await openAround(api, "r-garage", id(HIT), () => false);
    expect(serverState(HOME).streams["r-garage"]?.missed).toBeNull();

    // A server that answers: nothing missed.
    const answers = fakeApi(HOME, history());
    await disconnect(HOME);
    await connect(answers);
    arrive(HOME, ready({ user: person("u-matt", "Matt") }));
    await openAround(answers, "r-garage", id(HIT), () => true);
    expect(serverState(HOME).streams["r-garage"]?.missed).toBeNull();
    expect(missedIn(serverState(HOME), "r-garage")).toBe(false);
  });

  it("marks nothing once signed out while the read was out (#1006)", async () => {
    const room = history();
    const api = fakeApi(HOME, async (path: string) => {
      if (!path.includes("around=")) return room(path);
      await disconnect(HOME);
      throw new Error("signed out");
    });
    await connect(api);
    arrive(HOME, ready({ user: person("u-matt", "Matt") }));
    await openAround(api, "r-garage", id(HIT), () => true);
    expect(missedIn(serverState(HOME), "r-garage")).toBe(false);
  });

  it("lets go of the mark with its opening: Back to the newest, another jump, a fresh ready (#1006)", async () => {
    const api = refusing();
    await connect(api);
    arrive(HOME, ready({ user: person("u-matt", "Matt") }));
    await openAround(api, "r-garage", id(HIT), () => true);
    expect(missedIn(serverState(HOME), "r-garage")).toBe(true);
    await leaveWindow(api, "r-garage");
    expect(missedIn(serverState(HOME), "r-garage")).toBe(false);

    await openAround(api, "r-garage", id(HIT), () => true);
    expect(missedIn(serverState(HOME), "r-garage")).toBe(true);
    // Another jump's opening: on the wire, then landed.
    const another = openAround(api, "r-garage", id(HIT + 10));
    expect(missedIn(serverState(HOME), "r-garage")).toBe(false);
    await another;

    await openAround(api, "r-garage", id(HIT), () => true);
    expect(missedIn(serverState(HOME), "r-garage")).toBe(true);
    arrive(HOME, ready({ user: person("u-matt", "Matt"), session_id: "again" }));
    expect(missedIn(serverState(HOME), "r-garage")).toBe(false);
  });

  it("keeps saying so on the newest page when the mark is handed to leaveWindow, as a visit joining a loose landing back does (#1006)", async () => {
    const api = refusing();
    await connect(api);
    arrive(HOME, ready({ user: person("u-matt", "Matt") }));
    await openAround(api, "r-garage", id(HIT), () => true);
    // A visit coming back to a landing let go of at its newer end (`useLanding`).
    await leaveWindow(api, "r-garage", serverState(HOME).streams["r-garage"]?.missed ?? null);
    expect(serverState(HOME).streams["r-garage"]?.atEnd).toBe(true);
    expect(missedIn(serverState(HOME), "r-garage")).toBe(true);
  });

  it("says nothing when the newest page holds the message after all (#1006)", async () => {
    const api = refusing();
    await connect(api);
    arrive(HOME, ready({ user: person("u-matt", "Matt") }));
    await openAround(api, "r-garage", id(NEWEST - 3), () => true);
    expect(serverState(HOME).streams["r-garage"]?.messages.some((held) => held.id === id(NEWEST - 3))).toBe(true);
    expect(missedIn(serverState(HOME), "r-garage")).toBe(false);
  });

  it("lets go of it once reading back brings the message in, for good (#1006)", async () => {
    const api = refusing();
    await connect(api);
    arrive(HOME, ready({ user: person("u-matt", "Matt") }));
    // Further back than the newest page reaches.
    const missed = NEWEST - 120;
    await openAround(api, "r-garage", id(missed), () => true);
    expect(missedIn(serverState(HOME), "r-garage")).toBe(true);
    await loadOlder(api, "r-garage");
    expect(serverState(HOME).streams["r-garage"]?.messages.some((held) => held.id === id(missed))).toBe(true);
    expect(missedIn(serverState(HOME), "r-garage")).toBe(false);
    // Let go of, not worked out from what's held: reading far from the
    // message lets go of it again (#173), and the words mustn't come back.
    expect(serverState(HOME).streams["r-garage"]?.missed).toBeNull();
  });

  it("marks nothing for a failed read once the room was opened again while it waited (#1006)", async () => {
    // Each read waits until the test answers it, or fails it.
    const room = history();
    const waiting = new Map<string, (fail: boolean) => void>();
    const api = fakeApi(
      HOME,
      (path: string) => new Promise((resolve, reject) => waiting.set(path, (fail) => (fail ? reject(new Error("the server couldn't answer")) : resolve(room(path))))),
    );
    const settleRead = (part: string, fail: boolean) => [...waiting].find(([path]) => path.includes(part))?.[1](fail);
    await connect(api);
    arrive(HOME, ready({ user: person("u-matt", "Matt") }));
    const first = openAround(api, "r-garage", id(HIT), () => true);
    const second = openAround(api, "r-garage", id(HIT + 500), () => true);
    settleRead(`around=${id(HIT)}`, true);
    settleRead(`around=${id(HIT + 500)}`, false);
    await first;
    await second;
    // The first failed, but the second opening is the one on screen, and it landed.
    expect(serverState(HOME).streams["r-garage"]?.missed).toBeNull();
    expect(serverState(HOME).streams["r-garage"]?.messages.some((held) => held.id === id(HIT + 500))).toBe(true);
  });

  it("marks nothing in a new session for a read asked in the old one, and marks a read asked in the new one (#1006)", async () => {
    const room = history();
    const waiting = new Map<string, (fail: boolean) => void>();
    const api = fakeApi(
      HOME,
      (path: string) => new Promise((resolve, reject) => waiting.set(path, (fail) => (fail ? reject(new Error("the server couldn't answer")) : resolve(room(path))))),
    );
    const settleRead = (part: string, fail: boolean) => {
      const found = [...waiting].find(([path]) => path.includes(part));
      if (found === undefined) throw new Error(`nothing asked with ${part}`);
      waiting.delete(found[0]);
      found[1](fail);
    };
    await connect(api);
    arrive(HOME, ready({ user: person("u-matt", "Matt") }));
    const old = openAround(api, "r-garage", id(HIT), () => true);
    // The app reconnects afresh while the read is out, and the conversation
    // on screen opens again in the new session, at its newest.
    arrive(HOME, ready({ user: person("u-matt", "Matt"), session_id: "again" }));
    const reopened = openRoom(api, "r-garage");
    settleRead(`around=${id(HIT)}`, true);
    await old;
    settleRead("limit=", false);
    await reopened;
    expect(serverState(HOME).streams["r-garage"]?.missed).toBeNull();
    expect(missedIn(serverState(HOME), "r-garage")).toBe(false);

    // A jump whose lookup outlasted the reconnect asks its read in the new
    // session, and that read missing says so.
    const asked = openAround(api, "r-garage", id(HIT), () => true);
    settleRead(`around=${id(HIT)}`, true);
    await vi.waitFor(() => expect(waiting.size).toBe(1));
    settleRead("limit=", false);
    await asked;
    expect(missedIn(serverState(HOME), "r-garage")).toBe(true);
  });

  /**
   * The room's history, with every read held until the test answers it, so
   * the test decides the order two reads on the wire together come back in.
   */
  function heldHistory(): { api: AuthedApi; asked: string[]; answer: (part: string) => void } {
    const room = history();
    const asked: string[] = [];
    const waiting: { path: string; go: () => void }[] = [];
    const api = fakeApi(HOME, async (path: string) => {
      asked.push(path);
      await new Promise<void>((go) => waiting.push({ path, go }));
      return room(path);
    });
    const answer = (part: string): void => {
      const at = waiting.findIndex((read) => read.path.includes(part));
      const read = waiting[at];
      if (!read) throw new Error(`nothing waiting for ${part}`);
      waiting.splice(at, 1);
      read.go();
    };
    return { api, asked, answer };
  }

  /** Let every answered read land and fold in. */
  const settle = () => new Promise<void>((done) => setTimeout(done, 0));

  it("drops a read forwards that lands after going back to the newest, and asks for the newest page once (#266)", async () => {
    const { api, asked, answer } = heldHistory();
    await connect(api);
    arrive(HOME, ready({ user: person("u-matt", "Matt") }));
    const landing = openAround(api, "r-garage", id(HIT));
    answer("around=");
    await landing;

    // Reading forwards, and Back to the newest pressed while that read is on the wire.
    const forwards = loadNewer(api, "r-garage");
    const back = leaveWindow(api, "r-garage");
    answer("around=");
    await forwards;
    await settle();

    // The late read answered a room that has since started over: it changes nothing,
    // and the newest page is still the thing on its way.
    const waiting = serverState(HOME).streams["r-garage"];
    expect(waiting?.messages).toEqual([]);
    expect(waiting?.loading).toBe(true);
    // So scrolling in the meantime can't ask for the newest page a second time.
    await loadOlder(api, "r-garage");
    const newestPage = "/rooms/r-garage/messages?limit=100";
    expect(asked.filter((path) => path === newestPage)).toHaveLength(1);

    answer("?limit=100");
    await back;
    const stream = serverState(HOME).streams["r-garage"];
    expect(stream?.atEnd).toBe(true);
    expect(stream?.loading).toBe(false);
    expect(stream?.messages.at(-1)?.id).toBe(id(NEWEST));
    expect(stream?.messages.some((held) => held.id === id(HIT))).toBe(false);
    expect(asked.filter((path) => path === newestPage)).toHaveLength(1);
  });

  it("leaves no gap when a search hit lands after going back to the newest", async () => {
    const { api, answer } = heldHistory();
    await connect(api);
    arrive(HOME, ready({ user: person("u-matt", "Matt") }));
    // Back to the newest pressed while the window around the hit is still on its way.
    const landing = openAround(api, "r-garage", id(HIT));
    const back = leaveWindow(api, "r-garage");
    answer("around=");
    await landing;
    answer("?limit=100");
    await back;

    const stream = serverState(HOME).streams["r-garage"];
    const ids = (stream?.messages ?? []).map((held) => held.id);
    // The newest page, whole and attached, and nothing of the window beside it.
    expect(stream?.atEnd).toBe(true);
    expect(ids).toHaveLength(100);
    expect(ids[0]).toBe(id(NEWEST - 99));
    expect(ids.at(-1)).toBe(id(NEWEST));
  });
});

/**
 * Letting go of history nobody is looking at (#173).
 *
 * What matters is what is never allowed to happen while doing it: a gap in
 * what is held, a duplicate, or a message that arrived during a page and got
 * lost between the two.
 */
describe("letting go of history", () => {
  /** A room with `newest` messages that can grow while a page is on the wire. */
  function growingRoom(start: number): {
    get: (path: string) => Message[];
    grow: () => Message;
    duringWindow: { run: (() => void) | null };
  } {
    let newest = start;
    const duringWindow: { run: (() => void) | null } = { run: null };
    const get = (path: string): Message[] => {
      const url = new URL(`https://x${path}`);
      const roomId = url.pathname.split("/")[2] ?? "r-garage";
      const inRoom = (list: Message[]) => list.map((one) => ({ ...one, room_id: roomId }));
      const limit = Number(url.searchParams.get("limit") ?? "50");
      const around = url.searchParams.get("around");
      if (around !== null) {
        const at = Number(around.slice(1));
        // Answered as of now; anything posted during the round trip is not in it.
        const page = pageOf(Math.max(1, at - Math.ceil(limit / 2) + 1), Math.min(newest, at + Math.floor(limit / 2)));
        const run = duringWindow.run;
        duringWindow.run = null;
        run?.();
        return inRoom(page);
      }
      const before = url.searchParams.get("before");
      const top = before === null ? newest : Number(before.slice(1)) - 1;
      return inRoom(pageOf(Math.max(1, top - limit + 1), top));
    };
    const grow = (): Message => {
      newest += 1;
      return message(newest);
    };
    return { get, grow, duringWindow };
  }

  function held(roomId = "r-garage"): string[] {
    return (serverState(HOME).streams[roomId]?.messages ?? []).map((one) => one.id);
  }

  /** Consecutive ids, oldest first: no gap and no duplicate anywhere. */
  function expectContiguous(ids: string[]): void {
    const numbers = ids.map((one) => Number(one.slice(1)));
    for (let at = 1; at < numbers.length; at += 1) expect(numbers[at]).toBe((numbers[at - 1] ?? 0) + 1);
  }

  async function scrollBack(api: AuthedApi, pages: number): Promise<void> {
    for (let page = 0; page < pages; page += 1) await loadOlder(api, "r-garage");
  }

  beforeEach(async () => {
    await disconnect(HOME);
    invoked.length = 0;
  });

  it("keeps what is on screen plus a margin, and only past a threshold", async () => {
    const room = growingRoom(10_000);
    const api = fakeApi(HOME, room.get);
    await connect(api);
    arrive(HOME, ready({ user: person("u-matt", "Matt") }));
    await openRoom(api, "r-garage");
    await scrollBack(api, 6);
    // 700 held: under the threshold, so nothing is let go of.
    trimHistory(HOME, "r-garage", id(9_400), id(9_420));
    expect(held()).toHaveLength(700);

    await scrollBack(api, 4);
    expect(held()).toHaveLength(1_100);
    // Reading near the top of what is held: the newer end goes.
    trimHistory(HOME, "r-garage", id(8_950), id(8_980));
    const ids = held();
    expect(ids[0]).toBe(id(8_901));
    expect(ids[ids.length - 1]).toBe(id(9_280));
    expectContiguous(ids);
    const stream = serverState(HOME).streams["r-garage"];
    // No longer at the newest message: live messages wait on the server.
    expect(stream?.atEnd).toBe(false);
    expect(stream?.atStart).toBe(false);
  });

  /** The growing room, with a send answered as its newest message (#750). */
  async function sendingRoom(): Promise<{ api: AuthedApi; room: ReturnType<typeof growingRoom> }> {
    const room = growingRoom(10_000);
    const api = { ...fakeApi(HOME, room.get), post: async () => room.grow() } as unknown as AuthedApi;
    await connect(api);
    arrive(HOME, ready({ user: person("u-matt", "Matt") }));
    await openRoom(api, "r-garage");
    return { api, room };
  }

  const sentAs = () => serverState(HOME).streams["r-garage"]?.sentAs;

  it("lets a send's stand-in id go with its message when the room lets history go (#750)", async () => {
    const { api, room } = await sendingRoom();
    await sendMessage(api, "r-garage", "first");
    expect(Object.keys(sentAs() ?? {})).toEqual([id(10_001)]);
    // Everybody else talks on, until the send is out of the newest page.
    for (let n = 0; n < 120; n += 1) arrive(HOME, { s: n + 2, op: "message.create", d: room.grow() } as ServerFrame);
    releaseOtherRooms(HOME, "r-porch");
    expect(held()).not.toContain(id(10_001));
    expect(sentAs()).toBeUndefined();

    await sendMessage(api, "r-garage", "second");
    expect(Object.keys(sentAs() ?? {})).toEqual([id(10_122)]);
    await scrollBack(api, 8);
    trimHistory(HOME, "r-garage", id(9_300), id(9_320));
    expect(held()).not.toContain(id(10_122));
    expect(sentAs()).toBeUndefined();
  });

  it("keeps a send's stand-in id through reading forwards while its message is held (#750)", async () => {
    const { api, room } = await sendingRoom();
    await sendMessage(api, "r-garage", "first");
    for (let n = 0; n < 49; n += 1) arrive(HOME, { s: n + 2, op: "message.create", d: room.grow() } as ServerFrame);
    await scrollBack(api, 8);
    // The newer end goes down to the send: the room is behind, the send still held.
    trimHistory(HOME, "r-garage", id(9_690), id(9_701));
    expect(held().at(-1)).toBe(id(10_001));
    expect(serverState(HOME).streams["r-garage"]?.atEnd).toBe(false);

    await loadNewer(api, "r-garage");
    expect(held().at(-1)).toBe(id(10_050));
    expect(sentAs()).toEqual({ [id(10_001)]: expect.stringMatching(/^pending:/) });
  });

  // Every way the app changes a room's history, one after another, with the
  // same two things true after each: no entry for a message that isn't held,
  // and an entry for every send from here held ever since it was sent. Each
  // way once had to remember `sentAs` by hand, and two didn't (#759, #766).
  it("keeps each send's stand-in id in step with its message through every change to the history (#766)", async () => {
    const { api, room } = await sendingRoom();
    let frame = 1;
    const kept = new Set<string>();
    const check = (after: string) => {
      const holds = new Set(held());
      for (const sent of [...kept]) if (!holds.has(sent)) kept.delete(sent);
      const entries = Object.keys(sentAs() ?? {});
      expect(entries.filter((entry) => !holds.has(entry)), `${after}: entries for messages let go of`).toEqual([]);
      expect([...kept].filter((sent) => !entries.includes(sent)), `${after}: sends still held without their entry`).toEqual([]);
    };
    const send = async (body: string) => {
      await sendMessage(api, "r-garage", body);
      kept.add(held().at(-1) ?? "");
      check(`sending "${body}"`);
    };
    const live = (count: number) => {
      for (let n = 0; n < count; n += 1) arrive(HOME, { s: ++frame, op: "message.create", d: room.grow() } as ServerFrame);
      check(`${count} live messages`);
    };
    const newest = () => Number(held().at(-1)?.slice(1));

    await send("one");
    await send("two");
    live(3);
    const [one, two] = [...kept];
    arrive(HOME, { s: ++frame, op: "message.update", d: { ...message(Number(one?.slice(1))), body: "one, edited", edited_at: 1 } } as ServerFrame);
    check("an edit");
    arrive(HOME, { s: ++frame, op: "reaction.update", d: { message_id: one ?? "", key: "👍", count: 1, user_ids: ["u-eli"] } } as ServerFrame);
    check("a reaction");
    arrive(HOME, { s: ++frame, op: "message.delete", d: { id: two ?? "", room_id: "r-garage" } } as ServerFrame);
    check("a delete");

    await scrollBack(api, 8);
    check("older pages");
    // The newer end goes down to the newest send: the room is behind, the send still held.
    const sendAt = Number(two?.slice(1));
    trimHistory(HOME, "r-garage", id(sendAt - 311), id(sendAt - 300));
    expect(held().at(-1)).toBe(two);
    check("the newer end let go of, down to a send");
    await loadNewer(api, "r-garage");
    check("read forwards from there");
    trimHistory(HOME, "r-garage", id(sendAt - 700), id(sendAt - 690));
    check("the newer end let go of, sends and all");
    for (let read = 0; read < 20 && serverState(HOME).streams["r-garage"]?.atEnd !== true; read += 1) await loadNewer(api, "r-garage");
    check("read forwards to the newest");

    await send("three");
    live(120);
    releaseOtherRooms(HOME, "r-porch");
    check("another room opened, the send out of the newest page");
    await send("four");
    releaseOtherRooms(HOME, "r-porch");
    check("another room opened, the send in the newest page");

    await openAround(api, "r-garage", id(newest() - 400));
    check("a window around an older message");
    await leaveWindow(api, "r-garage");
    check("back to the newest");
    await send("five");
  });

  it("reads back to the newest without a gap after letting the newer end go", async () => {
    const room = growingRoom(10_000);
    const api = fakeApi(HOME, room.get);
    await connect(api);
    arrive(HOME, ready({ user: person("u-matt", "Matt") }));
    await openRoom(api, "r-garage");
    await scrollBack(api, 10);
    trimHistory(HOME, "r-garage", id(8_950), id(8_980));

    // A live message while the room is behind: dropped, and remembered as newest.
    const fresh = room.grow();
    arrive(HOME, { s: 2, op: "message.create", d: fresh } as ServerFrame);
    expect(held()).not.toContain(fresh.id);

    for (let read = 0; read < 40 && serverState(HOME).streams["r-garage"]?.atEnd !== true; read += 1) {
      await loadNewer(api, "r-garage");
    }
    const ids = held();
    expect(serverState(HOME).streams["r-garage"]?.atEnd).toBe(true);
    expect(ids[ids.length - 1]).toBe(fresh.id);
    expectContiguous(ids);
  });

  it("does not lose a message posted while the last page was on the wire", async () => {
    const room = growingRoom(10_000);
    const api = fakeApi(HOME, room.get);
    await connect(api);
    arrive(HOME, ready({ user: person("u-matt", "Matt") }));
    // Twenty messages short of the newest: one read forwards reaches the end,
    // and a message lands while that read is on the wire.
    await openAround(api, "r-garage", id(9_930));
    expect(serverState(HOME).streams["r-garage"]?.atEnd).toBe(false);
    let fresh: Message | null = null;
    room.duringWindow.run = () => {
      fresh = room.grow();
      arrive(HOME, { s: 2, op: "message.create", d: fresh } as ServerFrame);
    };
    await loadNewer(api, "r-garage");
    const ids = held();
    expect(fresh).not.toBeNull();
    expect(ids[ids.length - 1]).toBe(id(10_001));
    expect(serverState(HOME).streams["r-garage"]?.atEnd).toBe(true);
    expectContiguous(ids);
  });

  it("fetches the older end again without a gap after letting it go", async () => {
    const room = growingRoom(10_000);
    const api = fakeApi(HOME, room.get);
    await connect(api);
    arrive(HOME, ready({ user: person("u-matt", "Matt") }));
    await openRoom(api, "r-garage");
    await scrollBack(api, 10);
    // Back at the bottom: the older end goes, and the room stays live.
    trimHistory(HOME, "r-garage", id(9_980), id(10_000));
    expect(held()[0]).toBe(id(9_680));
    expect(serverState(HOME).streams["r-garage"]?.atEnd).toBe(true);

    await loadOlder(api, "r-garage");
    const ids = held();
    expect(ids[0]).toBe(id(9_580));
    expectContiguous(ids);
  });

  it("leaves a page in flight alone rather than trimming under it", async () => {
    let answer: (() => void) | null = null;
    let hold = false;
    const room = growingRoom(10_000);
    const api = fakeApi(HOME, async (path: string) => {
      if (hold && path.includes("before=")) await new Promise<void>((done) => { answer = done; });
      return room.get(path);
    });
    await connect(api);
    arrive(HOME, ready({ user: person("u-matt", "Matt") }));
    await openRoom(api, "r-garage");
    await scrollBack(api, 9);
    hold = true;
    const older = loadOlder(api, "r-garage");
    await vi.waitFor(() => expect(answer).not.toBeNull());
    trimHistory(HOME, "r-garage", id(9_980), id(10_000));
    expect(held()).toHaveLength(1_000);
    (answer as (() => void) | null)?.();
    await older;
    expect(held()).toHaveLength(1_100);
    expectContiguous(held());
  });

  it("keeps only the newest page of rooms you have left", async () => {
    const room = growingRoom(10_000);
    const api = fakeApi(HOME, room.get);
    await connect(api);
    arrive(HOME, ready({ user: person("u-matt", "Matt") }));
    await openRoom(api, "r-garage");
    await scrollBack(api, 4);
    await openAround(api, "r-den", id(5_000));
    await openRoom(api, "r-porch");

    releaseOtherRooms(HOME, "r-porch");
    const streams = serverState(HOME).streams;
    // The room you left keeps its newest page and stays live.
    expect(held("r-garage")).toHaveLength(100);
    expect(held("r-garage").at(-1)).toBe(id(10_000));
    expect(streams["r-garage"]?.atEnd).toBe(true);
    expectContiguous(held("r-garage"));
    // A window is dropped whole; walking back in opens the room fresh.
    expect(streams["r-den"]).toBeUndefined();
    // The room being opened is untouched.
    expect(held("r-porch")).toHaveLength(100);
  });

  it("drops an edit to a message that is not held instead of floating it above the rest", async () => {
    const room = growingRoom(10_000);
    const api = fakeApi(HOME, room.get);
    await connect(api);
    arrive(HOME, ready({ user: person("u-matt", "Matt") }));
    await openRoom(api, "r-garage");

    const old = { ...message(42), body: "edited", edited_at: 1 };
    arrive(HOME, { s: 2, op: "message.update", d: old } as ServerFrame);
    expect(held()).not.toContain(id(42));
    expectContiguous(held());
  });
});

/**
 * A room whose first page didn't come (#468).
 *
 * Waking a computer after a long sleep starts the session over, which throws
 * every room's history away, and the room on screen asks for its newest page
 * while the network may still be coming back. A first page that failed used to
 * leave the room in the store holding nothing, and opening it again did
 * nothing, because a room in the store counted as loaded: the room stayed
 * empty until the app was restarted.
 */
describe("a room whose first page didn't come (#468)", () => {
  const kyle = person("u-kyle", "Kyle");

  beforeEach(async () => {
    await disconnect(HOME);
    vi.useRealTimers();
  });

  /** Thirty messages, behind a network that fails every request while `down.now` is true. */
  function wakingRoom(): { api: AuthedApi; down: { now: boolean }; asked: () => number } {
    const down = { now: false };
    let asked = 0;
    const api = fakeApi(HOME, (path) => {
      asked += 1;
      if (down.now) throw new Error(`the network isn't back yet: ${path}`);
      return pageOf(1, 30);
    });
    return { api, down, asked: () => asked };
  }

  function held(): string[] {
    return (serverState(HOME).streams["r-garage"]?.messages ?? []).map((one) => one.id);
  }

  it("asks again on its own, and the room fills once the network is back", async () => {
    vi.useFakeTimers();
    const { api, down } = wakingRoom();
    await connect(api);
    arrive(HOME, ready({ user: kyle }));

    down.now = true;
    const opening = openRoom(api, "r-garage");
    await vi.advanceTimersByTimeAsync(0);
    expect(held()).toEqual([]);
    // Still trying, so nothing else asks for this room's pages meanwhile.
    expect(serverState(HOME).streams["r-garage"]?.loading).toBe(true);

    down.now = false;
    await vi.advanceTimersByTimeAsync(2_000);
    await opening;
    expect(held()).toHaveLength(30);
    expect(serverState(HOME).streams["r-garage"]?.loading).toBe(false);
  });

  it("asked again after giving up, keeps saying a jump couldn't reach its message there (#1006)", async () => {
    vi.useFakeTimers();
    const { api, down } = wakingRoom();
    await connect(api);
    arrive(HOME, ready({ user: kyle }));

    // The history around the message fails, and so does every try at the
    // newest page the jump falls back to.
    down.now = true;
    const jump = openAround(api, "r-garage", id(500), () => true);
    await vi.advanceTimersByTimeAsync(120_000);
    await jump;
    expect(held()).toEqual([]);
    expect(serverState(HOME).streams["r-garage"]?.loading).toBe(false);
    expect(serverState(HOME).streams["r-garage"]?.missed).toBe(id(500));

    // Coming back to it asks again (`useLanding`), with the network back:
    // still the jump's landing, still saying so.
    down.now = false;
    await openRoom(api, "r-garage");
    expect(held()).toHaveLength(30);
    expect(missedIn(serverState(HOME), "r-garage")).toBe(true);
  });

  it("opening the room again tries again, rather than taking an empty room for a loaded one", async () => {
    vi.useFakeTimers();
    const { api, down } = wakingRoom();
    await connect(api);
    arrive(HOME, ready({ user: kyle, session_id: "before-sleep" }));
    await openRoom(api, "r-garage");
    expect(held()).toHaveLength(30);

    // A night asleep: the server let the session go, so waking starts it over,
    // and every try to load the room fails.
    arrive(HOME, ready({ user: kyle, session_id: "after-wake" }));
    down.now = true;
    const opening = openRoom(api, "r-garage");
    await vi.advanceTimersByTimeAsync(120_000);
    await opening;
    expect(held()).toEqual([]);
    expect(serverState(HOME).streams["r-garage"]?.loading).toBe(false);

    // Closing the room and opening it again, with the network back.
    down.now = false;
    releaseOtherRooms(HOME, "r-porch");
    await openRoom(api, "r-garage");
    expect(held()).toHaveLength(30);
  });

  it("stops asking once the room has been started over", async () => {
    vi.useFakeTimers();
    const { api, down, asked } = wakingRoom();
    await connect(api);
    arrive(HOME, ready({ user: kyle, session_id: "one" }));
    down.now = true;
    const first = openRoom(api, "r-garage");
    await vi.advanceTimersByTimeAsync(0);
    expect(asked()).toBe(1);

    // The connection starts over while the first opening waits to ask again,
    // and the room is opened afresh.
    arrive(HOME, ready({ user: kyle, session_id: "two" }));
    down.now = false;
    await openRoom(api, "r-garage");
    expect(asked()).toBe(2);

    await vi.advanceTimersByTimeAsync(120_000);
    await first;
    expect(asked()).toBe(2);
    expect(held()).toHaveLength(30);
  });

  it("stops asking for a server signed out of", async () => {
    vi.useFakeTimers();
    const { api, down, asked } = wakingRoom();
    await connect(api);
    arrive(HOME, ready({ user: kyle }));
    down.now = true;
    const opening = openRoom(api, "r-garage");
    await vi.advanceTimersByTimeAsync(0);
    await disconnect(HOME);
    await vi.advanceTimersByTimeAsync(120_000);
    await opening;
    expect(asked()).toBe(1);
  });
});

/**
 * DMs in the store (SPEC §4.13, T-1302).
 *
 * The one thing that must never happen here is a DM ending up in `rooms`. The
 * wire keeps the two lists apart so that a surface drawing the server's rooms
 * cannot draw a private conversation by forgetting a filter, and this store
 * would hand that mistake straight back if it merged them.
 */
describe("DMs", () => {
  beforeEach(async () => {
    await Promise.all([disconnect(HOME), disconnect(WORK)]);
    invoked.length = 0;
  });

  it("keeps the two lists apart from the first frame", async () => {
    await connect(fakeApi(HOME));
    const matt = person("u-matt", "Matt");
    arrive(
      HOME,
      ready({
        user: matt,
        rooms: [room("r-garage", "garage", null)],
        dms: [dm("d1", ["u-matt", "u-callie"])],
      }),
    );

    const state = serverState(HOME);
    expect(state.rooms.map((r) => r.id)).toEqual(["r-garage"]);
    expect(state.dms.map((r) => r.id)).toEqual(["d1"]);
  });

  it("files a room.create by what the room says it is", async () => {
    await connect(fakeApi(HOME));
    arrive(HOME, ready({ user: person("u-matt", "Matt") }));

    arrive(HOME, { s: 2, op: "room.create", d: room("r-porch", "porch", null) } as ServerFrame);
    arrive(HOME, { s: 3, op: "room.create", d: dm("d1", ["u-matt", "u-callie"]) } as ServerFrame);

    const state = serverState(HOME);
    expect(state.rooms.map((r) => r.id)).toEqual(["r-porch"]);
    expect(state.dms.map((r) => r.id)).toEqual(["d1"]);
    expect(
      state.rooms.every((r) => r.kind === "room"),
      "a DM reached the room list",
    ).toBe(true);
  });

  it("updates a DM in place rather than adding it twice", async () => {
    await connect(fakeApi(HOME));
    arrive(HOME, ready({ user: person("u-matt", "Matt"), dms: [dm("d1", ["u-matt", "u-callie"])] }));

    // The same DM arriving again — which it does, because `POST /dms` answers
    // with it *and* the server publishes `room.create` to its members.
    arrive(HOME, {
      s: 2,
      op: "room.create",
      d: dm("d1", ["u-matt", "u-callie"], "m0001"),
    } as ServerFrame);

    const state = serverState(HOME);
    expect(state.dms).toHaveLength(1);
    expect(state.dms[0]?.last_message_id).toBe("m0001");
  });

  it("marks a server holding something new in a DM, and still not with a number", async () => {
    await connect(fakeApi(HOME));
    const matt = person("u-matt", "Matt");
    arrive(HOME, ready({ user: matt, dms: [dm("d1", ["u-matt", "u-callie"], "m0007")] }));

    // Nothing read in it yet, so there is something new — the same boolean the
    // rooms use, reached by the same route (SPEC §4.2).
    expect(hasNewActivity(serverState(HOME), "d1")).toBe(true);
  });

  it("doesn't mark a DM new for what you said yourself, from this device or another", async () => {
    await connect(fakeApi(HOME));
    const matt = person("u-matt", "Matt");
    arrive(HOME, ready({ user: matt, dms: [dm("d1", ["u-matt", "u-callie"])] }));
    expect(hasNewActivity(serverState(HOME), "d1")).toBe(false);

    // Callie writes: something new.
    arrive(HOME, { s: 2, op: "message.create", d: { ...message(1), room_id: "d1", author_id: "u-callie" } } as ServerFrame);
    expect(hasNewActivity(serverState(HOME), "d1")).toBe(true);

    // Matt answers from his computer, and this is his phone: answering is
    // catching up, so there's nothing new any more.
    arrive(HOME, { s: 3, op: "message.create", d: { ...message(2), room_id: "d1", author_id: "u-matt" } } as ServerFrame);
    expect(hasNewActivity(serverState(HOME), "d1")).toBe(false);

    // And Callie again: new again.
    arrive(HOME, { s: 4, op: "message.create", d: { ...message(3), room_id: "d1", author_id: "u-callie" } } as ServerFrame);
    expect(hasNewActivity(serverState(HOME), "d1")).toBe(true);
  });

  it("leaving a group, here or on another device, forgets it and all it held (#565)", async () => {
    const api = fakeApi(HOME, () => [{ ...message(5), room_id: "d1", author_id: "u-callie" }]);
    await connect(api);
    arrive(
      HOME,
      ready({
        user: person("u-matt", "Matt"),
        dms: [dm("d1", ["u-matt", "u-callie", "u-dave"]), dm("d2", ["u-matt", "u-callie"])],
      }),
    );
    await openRoom(api, "d1");
    arrive(HOME, { s: 2, op: "typing", d: { room_id: "d1", user_id: "u-callie" } } as ServerFrame);
    arrive(HOME, { s: 3, op: "message.create", d: { ...message(6), room_id: "d1", author_id: "u-callie" } } as ServerFrame);
    expect(serverState(HOME).streams["d1"]?.messages).toHaveLength(2);
    expect(hasNewActivity(serverState(HOME), "d1")).toBe(true);

    arrive(HOME, { s: 4, op: "dm.remove", d: { room_id: "d1" } } as ServerFrame);
    const state = serverState(HOME);
    // Gone from the list, and nothing left behind that could draw it, light
    // it or find it again; the one-to-one DM beside it is untouched.
    expect(state.dms.map((held) => held.id)).toEqual(["d2"]);
    expect(state.streams["d1"]).toBeUndefined();
    expect(state.typing["d1"]).toBeUndefined();
    expect(state.newest["d1"]).toBeUndefined();
    expect(hasNewActivity(state, "d1")).toBe(false);

    // Told twice (two windows replaying, say), it's still just gone.
    arrive(HOME, { s: 5, op: "dm.remove", d: { room_id: "d1" } } as ServerFrame);
    expect(serverState(HOME).dms.map((held) => held.id)).toEqual(["d2"]);
  });

  it("somebody else leaving keeps the group, with its new people and a line that's nothing new (#565)", async () => {
    await connect(fakeApi(HOME));
    arrive(HOME, ready({ user: person("u-matt", "Matt"), dms: [dm("d1", ["u-matt", "u-callie", "u-dave"])] }));

    arrive(HOME, { s: 2, op: "room.update", d: { ...dm("d1", ["u-matt", "u-dave"]), someone_left: true } } as ServerFrame);
    arrive(HOME, { s: 3, op: "message.create", d: { ...message(7), room_id: "d1", author_id: "u-callie", body: "left", left: true } } as ServerFrame);

    const state = serverState(HOME);
    expect(state.dms).toHaveLength(1);
    expect(state.dms[0]?.member_ids).toEqual(["u-matt", "u-dave"]);
    expect(state.dms[0]?.someone_left).toBe(true);
    // The line is in the history for whoever opens it, and calls nobody over.
    expect(hasNewActivity(state, "d1")).toBe(false);
  });

  it("a person who is in no DMs has an empty list, not somebody else's", async () => {
    await connect(fakeApi(HOME));
    // `ready` carries the DMs *this person* is in, so a stranger's client has
    // nothing to draw. The server is what enforces it; this asserts the client
    // has no other source for the list.
    arrive(HOME, ready({ user: person("u-dave", "Dave"), rooms: [room("r-garage", "garage", null)] }));

    const state = serverState(HOME);
    expect(state.dms).toEqual([]);
    expect(state.rooms).toHaveLength(1);
  });
});

/**
 * Sending before the server answers (#128).
 *
 * A message shows the moment Enter is pressed, as a stand-in next to the room's
 * confirmed history, and is swapped for the real one when the server confirms
 * it. It is confirmed twice, by two routes: the answer to the send, and the
 * room's live announcement of the new message, which can arrive first.
 * Whichever lands first clears the stand-in. Getting that wrong shows a message
 * twice, or loses one, and only under real timing — so each order is driven
 * here by hand.
 */
describe("sending before the server answers", () => {
  /** One send's answer, held until the test lets it go. */
  interface Held {
    path: string;
    body: unknown;
    answer: (message: Message) => void;
    refuse: (error: Error) => void;
  }

  /** An API whose rooms open empty and whose sends wait to be answered. */
  function sendingApi(): { api: AuthedApi; held: Held[] } {
    const held: Held[] = [];
    const stub = {
      baseUrl: HOME,
      accessToken: async () => ({ token: "token", expiresAt: 0 }),
      get: async () => [],
      post: (path: string, body: unknown) =>
        new Promise<Message>((answer, refuse) => held.push({ path, body, answer, refuse })),
    };
    // The same confinement as `fakeApi`: the store touches only these members.
    return { api: stub as unknown as AuthedApi, held };
  }

  /** The server's copy of a send: a real id, and what was said. */
  function confirmed(at: number, body: string): Message {
    return { ...message(at), body };
  }

  /** What the room draws, top to bottom: confirmed history, then the sends still open. */
  function shown(): string[] {
    const stream = serverState(HOME).streams["r-garage"];
    return [...(stream?.messages ?? []), ...(stream?.pending.map((one) => one.message) ?? [])].map(
      (one) => one.body,
    );
  }

  function stillOpen(): number {
    return serverState(HOME).streams["r-garage"]?.pending.length ?? 0;
  }

  async function openGarage(): Promise<{ api: AuthedApi; held: Held[] }> {
    const sending = sendingApi();
    await connect(sending.api);
    arrive(HOME, ready({ user: person("u-matt", "Matt"), rooms: [room("r-garage", "garage", null)] }));
    await openRoom(sending.api, "r-garage");
    return sending;
  }

  beforeEach(async () => {
    await disconnect(HOME);
    invoked.length = 0;
  });

  it("shows a message the moment it is sent, before the server answers", async () => {
    const { api, held } = await openGarage();

    const sent = sendMessage(api, "r-garage", "hello");

    expect(shown()).toEqual(["hello"]);
    expect(serverState(HOME).streams["r-garage"]?.messages).toEqual([]);
    expect(serverState(HOME).streams["r-garage"]?.pending[0]?.message.author_id).toBe("u-matt");
    expect(held).toHaveLength(1);
    expect(held[0]?.path).toBe("/rooms/r-garage/messages");
    expect(held[0]?.body).toEqual({ body: "hello", reply_to: null, attachment_ids: null, nonce: expect.any(String) });

    held[0]?.answer(confirmed(1, "hello"));
    await sent;

    expect(shown()).toEqual(["hello"]);
    expect(stillOpen()).toBe(0);
    expect(serverState(HOME).streams["r-garage"]?.messages.map((one) => one.id)).toEqual([id(1)]);
  });

  it("shows two sends at once, in the order they were sent", async () => {
    const { api, held } = await openGarage();

    const first = sendMessage(api, "r-garage", "one");
    const second = sendMessage(api, "r-garage", "two");

    // Neither waits on the other: both are on the wire, and both show.
    expect(held).toHaveLength(2);
    expect(shown()).toEqual(["one", "two"]);

    held[0]?.answer(confirmed(1, "one"));
    held[1]?.answer(confirmed(2, "two"));
    await Promise.all([first, second]);

    expect(shown()).toEqual(["one", "two"]);
    expect(stillOpen()).toBe(0);
  });

  it("keeps both, in order and once each, when the second is answered first", async () => {
    const { api, held } = await openGarage();

    const first = sendMessage(api, "r-garage", "one");
    const second = sendMessage(api, "r-garage", "two");

    held[1]?.answer(confirmed(2, "two"));
    await second;
    // The second is confirmed and the first is still a stand-in: both show.
    expect(shown()).toEqual(["two", "one"]);
    expect(stillOpen()).toBe(1);

    held[0]?.answer(confirmed(1, "one"));
    await first;
    // Confirmed history is in the server's order, which is the order sent.
    expect(shown()).toEqual(["one", "two"]);
    expect(stillOpen()).toBe(0);

    // The live announcements come in afterwards, and change nothing.
    arrive(HOME, { s: 2, op: "message.create", d: confirmed(1, "one") } as ServerFrame);
    arrive(HOME, { s: 3, op: "message.create", d: confirmed(2, "two") } as ServerFrame);
    expect(shown()).toEqual(["one", "two"]);
  });

  it("shows one message when the live copy beats the answer to the send", async () => {
    const { api, held } = await openGarage();

    const sent = sendMessage(api, "r-garage", "hello");
    arrive(HOME, { s: 2, op: "message.create", d: confirmed(1, "hello") } as ServerFrame);

    // The announcement confirmed it: the stand-in has gone, the real one is there.
    expect(stillOpen()).toBe(0);
    expect(shown()).toEqual(["hello"]);

    held[0]?.answer(confirmed(1, "hello"));
    await sent;

    expect(shown()).toEqual(["hello"]);
    expect(serverState(HOME).streams["r-garage"]?.messages.map((one) => one.id)).toEqual([id(1)]);
  });

  it("keeps a confirmed send's stand-in id beside it, by either route, swapped in one change (#750)", async () => {
    const { api, held } = await openGarage();
    const sentAs = () => serverState(HOME).streams["r-garage"]?.sentAs;

    const answered = sendMessage(api, "r-garage", "by the answer");
    const first = serverState(HOME).streams["r-garage"]?.pending[0]?.message.id;
    // Every change the room goes through still shows it, as the stand-in or as itself.
    const changes: string[][] = [];
    const stop = onStateChange(() => changes.push(shown()));
    held[0]?.answer(confirmed(1, "by the answer"));
    await answered;
    stop();
    expect(changes.length).toBeGreaterThan(0);
    expect(changes.every((bodies) => bodies.filter((body) => body === "by the answer").length === 1)).toBe(true);
    expect(sentAs()).toEqual({ [id(1)]: first });

    const announced = sendMessage(api, "r-garage", "by the announcement");
    const second = serverState(HOME).streams["r-garage"]?.pending[0]?.message.id;
    arrive(HOME, { s: 2, op: "message.create", d: confirmed(2, "by the announcement") } as ServerFrame);
    expect(sentAs()).toEqual({ [id(1)]: first, [id(2)]: second });
    // The answer coming after changes nothing.
    held[1]?.answer(confirmed(2, "by the announcement"));
    await announced;
    expect(sentAs()).toEqual({ [id(1)]: first, [id(2)]: second });
    expect(stillOpen()).toBe(0);
  });

  it("keeps the same words sent twice as two messages", async () => {
    const { api, held } = await openGarage();

    const first = sendMessage(api, "r-garage", "same");
    const second = sendMessage(api, "r-garage", "same");
    expect(shown()).toEqual(["same", "same"]);

    // One announcement clears one stand-in, never both.
    arrive(HOME, { s: 2, op: "message.create", d: confirmed(1, "same") } as ServerFrame);
    expect(stillOpen()).toBe(1);
    expect(shown()).toEqual(["same", "same"]);

    held[0]?.answer(confirmed(1, "same"));
    await first;
    expect(shown()).toEqual(["same", "same"]);

    arrive(HOME, { s: 3, op: "message.create", d: confirmed(2, "same") } as ServerFrame);
    held[1]?.answer(confirmed(2, "same"));
    await second;

    expect(stillOpen()).toBe(0);
    expect(serverState(HOME).streams["r-garage"]?.messages.map((one) => one.id)).toEqual([id(1), id(2)]);
  });

  it("takes a refused send off the screen and throws", async () => {
    const { api, held } = await openGarage();

    const sent = sendMessage(api, "r-garage", "hello");
    expect(shown()).toEqual(["hello"]);

    held[0]?.refuse(new Error("refused"));
    // Thrown, not swallowed: the composer still has the words and can say so.
    await expect(sent).rejects.toThrow("refused");

    expect(shown()).toEqual([]);
  });

  it("sends the one-time key it's given, and a new one with each send given none (#524)", async () => {
    const { api, held } = await openGarage();
    const keyOf = (body: unknown) =>
      typeof body === "object" && body !== null && "nonce" in body && typeof body.nonce === "string" ? body.nonce : null;

    const first = sendMessage(api, "r-garage", "same");
    const second = sendMessage(api, "r-garage", "same");
    const retry = sendMessage(api, "r-garage", "same", null, [], "the-first-try");

    const [one, two, three] = held.map((call) => keyOf(call.body));
    expect(one).not.toBeNull();
    expect(two).not.toBeNull();
    expect(two).not.toBe(one);
    expect(three).toBe("the-first-try");

    held[0]?.answer(confirmed(1, "same"));
    held[1]?.answer(confirmed(2, "same"));
    held[2]?.answer(confirmed(1, "same"));
    await Promise.all([first, second, retry]);
    // The retry was answered with the message the first try saved: held once.
    expect(serverState(HOME).streams["r-garage"]?.messages.map((message) => message.id)).toEqual([id(1), id(2)]);
    expect(stillOpen()).toBe(0);
  });
});

describe("report and block (PROTOCOL §5, T-1605)", () => {
  beforeEach(async () => {
    await disconnect(HOME);
  });

  const notFound = new ApiError(404, { code: "NOT_FOUND", message: "Not here.", retry_after_ms: null });

  it("a block made on another device holds here at once, and an unblock lifts it", async () => {
    await connect(fakeApi(HOME));
    arrive(HOME, ready({ user: person("u-matt", "Matt") }));
    arrive(HOME, { s: 2, op: "block.update", d: { user_id: "u-dex", blocked: true } } as ServerFrame);
    expect(serverState(HOME).blocked).toEqual(["u-dex"]);
    arrive(HOME, { s: 3, op: "block.update", d: { user_id: "u-dex", blocked: true } } as ServerFrame);
    expect(serverState(HOME).blocked).toEqual(["u-dex"]);
    arrive(HOME, { s: 4, op: "block.update", d: { user_id: "u-dex", blocked: false } } as ServerFrame);
    expect(serverState(HOME).blocked).toEqual([]);
  });

  it("what a blocked person says is nothing new, and a DM with only them never lights", async () => {
    await connect(fakeApi(HOME));
    // Dex's DM had something unread before the block.
    arrive(HOME, ready({ user: person("u-matt", "Matt"), rooms: [room("r-garage", "garage", null)], dms: [dm("d1", ["u-matt", "u-dex"], "m0005")] }));
    expect(hasNewActivity(serverState(HOME), "d1")).toBe(true);
    arrive(HOME, { s: 2, op: "block.update", d: { user_id: "u-dex", blocked: true } } as ServerFrame);
    expect(hasNewActivity(serverState(HOME), "d1")).toBe(false);

    // In a room, Dex saying something makes nothing new; Callie still does.
    arrive(HOME, { s: 3, op: "message.create", d: { ...message(10), author_id: "u-dex" } } as ServerFrame);
    expect(hasNewActivity(serverState(HOME), "r-garage")).toBe(false);
    arrive(HOME, { s: 4, op: "message.create", d: { ...message(11), author_id: "u-callie" } } as ServerFrame);
    expect(hasNewActivity(serverState(HOME), "r-garage")).toBe(true);
  });

  it("a new message of the day is nothing new, though it's in the room (#464)", async () => {
    await connect(fakeApi(HOME));
    arrive(HOME, ready({ user: person("u-matt", "Matt"), rooms: [room("r-garage", "garage", null)] }));
    // The line arrives like any message, so an open room shows it…
    arrive(HOME, { s: 2, op: "message.create", d: { ...message(10), author_id: "u-callie", motd: true } } as ServerFrame);
    // …but the room's label keeps its weight.
    expect(hasNewActivity(serverState(HOME), "r-garage")).toBe(false);
    arrive(HOME, { s: 3, op: "message.create", d: { ...message(11), author_id: "u-callie" } } as ServerFrame);
    expect(hasNewActivity(serverState(HOME), "r-garage")).toBe(true);
  });

  it("somebody joining voice is nothing new, though it's in the history (#473)", async () => {
    await connect(fakeApi(HOME));
    arrive(HOME, ready({ user: person("u-matt", "Matt"), rooms: [room("r-garage", "garage", null)] }));
    arrive(HOME, { s: 2, op: "message.create", d: { ...message(10), author_id: "u-callie", body: "joined voice", voice_join: true } } as ServerFrame);
    expect(hasNewActivity(serverState(HOME), "r-garage")).toBe(false);
    arrive(HOME, { s: 3, op: "message.create", d: { ...message(11), author_id: "u-callie" } } as ServerFrame);
    expect(hasNewActivity(serverState(HOME), "r-garage")).toBe(true);
  });

  it("a new poll makes a room bold like anything said; its closed line doesn't (#474)", async () => {
    await connect(fakeApi(HOME));
    arrive(HOME, ready({ user: person("u-matt", "Matt"), rooms: [room("r-garage", "garage", null)] }));
    arrive(HOME, { s: 2, op: "message.create", d: { ...message(10), author_id: "u-callie", poll_closed: { poll_id: "m1", question: "Which?", winners: [] } } } as ServerFrame);
    expect(hasNewActivity(serverState(HOME), "r-garage")).toBe(false);
    arrive(HOME, { s: 3, op: "message.create", d: { ...message(11), author_id: "u-callie", poll: { question: "Which faction?", choices: [{ text: "Horde", voter_ids: [] }, { text: "Alliance", voter_ids: [] }], multi: false, closes_at: 9e12, closed_at: null, closed_by: null } } } as ServerFrame);
    expect(hasNewActivity(serverState(HOME), "r-garage")).toBe(true);
  });

  it("loads who you've blocked, and a server from before blocks has nobody", async () => {
    let answer: () => unknown = () => ["u-dex"];
    const api = fakeApi(HOME, (path) => {
      expect(path).toBe("/me/blocks");
      return answer();
    });
    await connect(api);
    arrive(HOME, ready({ user: person("u-matt", "Matt") }));
    await loadBlocks(api);
    expect(serverState(HOME).blocked).toEqual(["u-dex"]);

    answer = () => {
      throw notFound;
    };
    await loadBlocks(api);
    expect(serverState(HOME).blocked).toEqual([]);
  });

  it("a block shows at once, and one the server refuses is put back", async () => {
    const calls: string[] = [];
    let refuse = false;
    const api = {
      baseUrl: HOME,
      accessToken: async () => ({ token: "t", expiresAt: 0 }),
      put: async (path: string) => {
        calls.push(`PUT ${path}`);
        if (refuse) throw new Error("refused");
      },
      delete: async (path: string) => {
        calls.push(`DELETE ${path}`);
      },
    } as unknown as AuthedApi;
    await connect(api);
    arrive(HOME, ready({ user: person("u-matt", "Matt") }));

    const blocking = setBlocked(api, "u-dex", true);
    expect(serverState(HOME).blocked).toEqual(["u-dex"]);
    await blocking;
    await setBlocked(api, "u-dex", false);
    expect(serverState(HOME).blocked).toEqual([]);
    expect(calls).toEqual(["PUT /me/blocks/u-dex", "DELETE /me/blocks/u-dex"]);

    refuse = true;
    await expect(setBlocked(api, "u-dex", true)).rejects.toThrow("refused");
    expect(serverState(HOME).blocked).toEqual([]);
  });

  it("the host's open reports load, and are asked for again when they change; nobody else's app asks", async () => {
    const asked: string[] = [];
    const host = { ...person("u-matt", "Matt"), is_host: true };
    const api = fakeApi(HOME, (path) => {
      asked.push(path);
      return [{ id: "r1", reporter_id: "u-callie", user_id: "u-dex", message: null, note: null, created_at: 1 }];
    });
    await connect(api);
    // The server's `ready` says you're the host, and that's what asks: the
    // app opening a server asks before the server has said who you are, and
    // that ask finds nobody and gives up.
    await loadReports(api);
    expect(asked).toEqual([]);
    arrive(HOME, ready({ user: host }));
    await vi.waitFor(() => expect(serverState(HOME).reports?.map((report) => report.id)).toEqual(["r1"]));
    expect(asked.filter((path) => path === "/reports")).toHaveLength(1);
    arrive(HOME, { s: 2, op: "reports.changed", d: {} } as ServerFrame);
    await vi.waitFor(() => expect(asked.filter((path) => path === "/reports")).toHaveLength(2));

    // Every connection's `ready` asks again: they may have changed meanwhile.
    await disconnect(HOME);
    asked.length = 0;
    await connect(api);
    arrive(HOME, ready({ user: host }));
    await vi.waitFor(() => expect(asked.filter((path) => path === "/reports")).toHaveLength(1));
    expect(serverState(HOME).reports?.map((report) => report.id)).toEqual(["r1"]);

    await disconnect(HOME);
    const member = fakeApi(HOME);
    await connect(member);
    arrive(HOME, ready({ user: person("u-callie", "Callie") }));
    // A member's app never asks: `fakeApi` without answers would throw.
    await loadReports(member);
    expect(serverState(HOME).reports).toBeNull();
  });

  it("a co-host's reports load too: when the host makes them one, and gone when they stop being one (#424)", async () => {
    const asked: string[] = [];
    const callie = person("u-callie", "Callie");
    const api = fakeApi(HOME, (path) => {
      asked.push(path);
      return [{ id: "r1", reporter_id: "u-dex", user_id: "u-sam", message: null, note: null, created_at: 1 }];
    });
    await disconnect(HOME);
    await connect(api);
    arrive(HOME, ready({ user: callie }));
    await loadReports(api);
    expect(asked).toEqual([]);

    // Made a co-host while connected: their app asks then, not at the next `ready`.
    arrive(HOME, { s: 2, op: "user.update", d: { ...callie, is_cohost: true } });
    await vi.waitFor(() => expect(serverState(HOME).reports?.map((report) => report.id)).toEqual(["r1"]));
    arrive(HOME, { s: 3, op: "reports.changed", d: {} } as ServerFrame);
    await vi.waitFor(() => expect(asked.filter((path) => path === "/reports")).toHaveLength(2));

    // Somebody else's change asks nothing.
    arrive(HOME, { s: 4, op: "user.update", d: { ...person("u-dex", "Dex"), is_cohost: true } });
    expect(asked.filter((path) => path === "/reports")).toHaveLength(2);

    // No longer one: the reports go with it.
    arrive(HOME, { s: 5, op: "user.update", d: callie });
    expect(serverState(HOME).reports).toBeNull();
    await disconnect(HOME);
  });
});

describe("a server's own emoji (#359)", () => {
  beforeEach(async () => {
    await disconnect(HOME);
  });

  const porch: CustomEmoji = { id: "e1", name: "porch_light", url: "/files/e1", animated: false, created_by: "u-matt", created_at: 1_790_000_000_000 };

  it("come with ready and are replaced whole by an update", async () => {
    await connect(fakeApi(HOME));
    arrive(HOME, ready({ user: person("u-matt", "Matt"), emoji: [] }));
    expect(serverState(HOME).emoji).toEqual([]);
    expect(serverState(HOME).ownEmoji).toBe(true);
    arrive(HOME, { s: 2, op: "emoji.update", d: { emoji: [porch] } });
    expect(serverState(HOME).emoji).toEqual([porch]);
  });

  it("a server from before them has none, and says it can't hold any", async () => {
    await connect(fakeApi(HOME));
    arrive(HOME, ready({ user: person("u-matt", "Matt") }));
    expect(serverState(HOME).emoji).toEqual([]);
    expect(serverState(HOME).ownEmoji).toBe(false);
  });
});

describe("reactions (#485)", () => {
  beforeEach(async () => {
    await disconnect(HOME);
  });

  /** A room of three messages, opened, with you signed in as Matt. */
  async function opened(react?: (id: string, key: string, on: boolean) => Promise<void>): Promise<AuthedApi> {
    const api = fakeApi(HOME, () => pageOf(1, 3));
    if (react) Object.assign(api, { react });
    await connect(api);
    arrive(HOME, ready({ user: person("u-matt", "Matt"), rooms: [room("r-garage", "garage", id(3))] }));
    await openRoom(api, "r-garage");
    return api;
  }

  const held = (at: number) => serverState(HOME).streams["r-garage"]?.messages.find((one) => one.id === id(at));

  it("a server says it takes them; one from before doesn't, and gets none", async () => {
    await connect(fakeApi(HOME));
    arrive(HOME, ready({ user: person("u-matt", "Matt"), reactions: true }));
    expect(serverState(HOME).reactions).toBe(true);
    arrive(HOME, ready({ user: person("u-matt", "Matt") }));
    expect(serverState(HOME).reactions).toBe(false);
  });

  it("a reaction changes its message and nothing else: nothing new, nothing read", async () => {
    await opened();
    const newest = serverState(HOME).newest["r-garage"];
    const read = serverState(HOME).read["r-garage"];
    arrive(HOME, { s: 2, op: "reaction.update", d: { message_id: id(1), key: "🔥", count: 1, user_ids: ["u-callie"] } });
    expect(held(1)?.reactions).toEqual([{ key: "🔥", count: 1, user_ids: ["u-callie"] }]);
    expect(serverState(HOME).newest["r-garage"]).toBe(newest);
    expect(serverState(HOME).read["r-garage"]).toBe(read);

    arrive(HOME, { s: 3, op: "reaction.update", d: { message_id: id(1), key: "🔥", count: 0, user_ids: [] } });
    expect(held(1)?.reactions).toEqual([]);
    // One for a message nobody has loaded changes nothing at all.
    const before = serverState(HOME);
    arrive(HOME, { s: 4, op: "reaction.update", d: { message_id: id(99), key: "🔥", count: 1, user_ids: ["u-callie"] } });
    expect(serverState(HOME).streams).toBe(before.streams);
  });

  it("yours shows at once, and a refusal puts it back as it was", async () => {
    const calls: string[] = [];
    let refuse = false;
    const api = await opened(async (messageId, key, on) => {
      calls.push(`${on ? "PUT" : "DELETE"} ${messageId} ${key}`);
      if (refuse) throw new ApiError(409, { code: "CONFLICT", message: "This message has six different reactions, the most it can hold. Add yours to one of them.", retry_after_ms: null });
    });
    const first = held(2);
    if (!first) throw new Error("not loaded");
    await reactTo(api, first, "👍", true);
    expect(held(2)?.reactions).toEqual([{ key: "👍", count: 1, user_ids: ["u-matt"] }]);

    refuse = true;
    const now = held(2);
    if (!now) throw new Error("not loaded");
    await expect(reactTo(api, now, "🤣", true)).rejects.toThrow("six different reactions");
    expect(held(2)?.reactions).toEqual([{ key: "👍", count: 1, user_ids: ["u-matt"] }]);
    expect(calls).toEqual([`PUT ${id(2)} 👍`, `PUT ${id(2)} 🤣`]);
  });
});

describe("a password change on this device (#496)", () => {
  beforeEach(async () => {
    await disconnect(HOME);
    invoked.length = 0;
  });
  afterEach(() => vi.unstubAllGlobals());

  // The server ends every sign-in the moment it takes the change, this
  // device's connection too, before its answer is back. The core asks for a
  // token, is handed the one this sign-in holds, is refused, and asks again,
  // which renews. That renewal has to wait for the pair the answer brings:
  // spending the refresh token the change just ended is refused, and signs
  // the device out. An app from before #496 does exactly that when the
  // answer is slower than its reconnecting.
  it("hands the core the new pair, and never spends the refresh token the change ended", async () => {
    const onSignedOut = vi.fn();
    const api = new AuthedApi(
      HOME,
      { accessToken: "old-access", refreshToken: "old-refresh", expiresAt: Date.now() + 600_000 },
      { onTokens: () => undefined, onSignedOut },
    );
    const fetched: string[] = [];
    let answer: (response: Response) => void = () => {
      throw new Error("nothing has been asked yet");
    };
    vi.stubGlobal("fetch", (input: string | URL) => {
      fetched.push(String(input));
      return new Promise<Response>((resolve) => {
        answer = resolve;
      });
    });
    const handed = () =>
      invoked.filter((call) => call.cmd === "gateway_connect" || call.cmd === "gateway_token").map((call) => call.args.token);

    await connect(api);
    statusOf(HOME, { kind: "ready", latency_ms: 1 });
    const changing = api.changePassword({ current_password: "old-secret", new_password: "new-secret" });

    // Told "unauthenticated": the core asks, and gets the token it had.
    statusOf(HOME, { kind: "needs_token" });
    await vi.waitFor(() => expect(handed()).toEqual(["old-access", "old-access"]));
    // That is refused as well, so it asks again, while the answer is still out.
    statusOf(HOME, { kind: "needs_token" });
    await Promise.resolve();
    expect(fetched).toEqual([`${HOME}/api/v1/me/password`]);

    answer(
      Response.json({ access_token: "changed-access", refresh_token: "changed-refresh", expires_in: 900, user: person("u-matt", "Matt") }),
    );
    await expect(changing).resolves.toBe(true);
    await vi.waitFor(() => expect(handed().at(-1)).toBe("changed-access"));
    expect(fetched).toEqual([`${HOME}/api/v1/me/password`]);
    expect(onSignedOut).not.toHaveBeenCalled();
  });
});

describe("a message somebody linked to (#993)", () => {
  beforeEach(async () => {
    await Promise.all([disconnect(HOME), disconnect(WORK)]);
    vi.useRealTimers();
    invoked.length = 0;
  });

  /** An `AuthedApi` whose `message` answers from `answer`, counting what it's asked. */
  function linkApi(answer: (id: string) => Promise<Message>): { api: AuthedApi; asked: string[] } {
    const asked: string[] = [];
    const stub = {
      baseUrl: HOME,
      accessToken: async () => ({ token: "token", expiresAt: 0 }),
      message: (id: string) => {
        asked.push(id);
        return answer(id);
      },
    };
    return { api: stub as unknown as AuthedApi, asked };
  }

  const notFound = () => new ApiError(404, { code: "NOT_FOUND", message: "No such message on this server.", retry_after_ms: null });
  const busy = () => new ApiError(503, { code: "INTERNAL", message: "The server is busy.", retry_after_ms: 2_000 });
  const old = () => new TransportError(`${HOME} answered with 405, but not in Linger's format. Is that address a Linger server?`, 405);
  const up = { kind: "ready", latency_ms: 20 };
  const down = { kind: "waiting", retry_in_ms: 1000, reason: "the server closed the connection" };
  const edit = (s: number) => ({ s, op: "message.update", d: { ...message(5), body: "changed my mind", edited_at: 9 } }) as ServerFrame;

  async function connected(answer: (id: string) => Promise<Message>) {
    const made = linkApi(answer);
    await connect(made.api);
    statusOf(HOME, up);
    arrive(HOME, ready({ user: person("u-matt", "Matt"), rooms: [room("r-garage", "garage", null)], dms: [dm("d1", ["u-matt", "u-callie"])] }));
    return made;
  }

  /** A server whose answers wait until the test lets each one go, in order: what `found` says when it's let go. */
  async function heldBack(found: (asking: string) => Message | Error) {
    const out: (() => void)[] = [];
    const made = await connected(
      (asking) =>
        new Promise<Message>((resolve, reject) =>
          out.push(() => {
            const now = found(asking);
            if (now instanceof Error) reject(now);
            else resolve(now);
          }),
        ),
    );
    return { ...made, letGo: () => out.shift()?.(), waiting: () => out.length };
  }

  /** A message's words, when that's what it is. */
  const bodyOf = (got: Linked | "old" | null | undefined) => (got != null && got !== "old" && got.kind === "message" ? got.message.body : null);

  it("a card asks the server once, however many cards ask, and keeps the answer", async () => {
    const { api, asked } = await connected(async () => message(5));
    await Promise.all([lookUpLinked(api, id(5)), lookUpLinked(api, id(5))]);
    await lookUpLinked(api, id(5));
    expect(asked).toEqual([id(5)]);
    expect(serverState(HOME).linked[id(5)]).toEqual({ kind: "message", message: message(5) });
    expect(serverState(HOME).linkedAsking).toEqual({});
  });

  it("a card keeps the server's 404 as one it can't see", async () => {
    const { api } = await connected(async () => {
      throw notFound();
    });
    await lookUpLinked(api, id(9));
    expect(serverState(HOME).linked[id(9)]).toEqual({ kind: "unseen" });
  });

  it("a card's failure keeps nothing and starts no timer: it asks again only when it's drawn again (#993 review, round 4)", async () => {
    vi.useFakeTimers();
    let reachable = false;
    const { api, asked } = await connected(async () => {
      if (!reachable) throw busy();
      return message(5);
    });
    const timers = vi.getTimerCount();
    await lookUpLinked(api, id(5));
    expect(serverState(HOME).linked[id(5)]).toBeUndefined();
    expect(serverState(HOME).linkedAsking).toEqual({});
    expect(vi.getTimerCount()).toBe(timers);
    // Not after the two seconds the server asked for, nor ten minutes.
    await vi.advanceTimersByTimeAsync(600_000);
    expect(asked).toEqual([id(5)]);
    // Drawn again, as the cards are when the connection comes back.
    reachable = true;
    await lookUpLinked(api, id(5));
    expect(asked).toEqual([id(5), id(5)]);
    expect(serverState(HOME).linked[id(5)]).toEqual({ kind: "message", message: message(5) });
  });

  it("a card's ask that hangs through the connection going down and back up is dropped, and the card drawn again asks afresh", async () => {
    const answers: ((found: Message) => void)[] = [];
    const { api, asked } = await connected(() => new Promise<Message>((resolve) => answers.push(resolve)));
    const hung = lookUpLinked(api, id(5));
    // No fresh `ready`: the connection resumed, and the cards are drawn again.
    statusOf(HOME, down);
    statusOf(HOME, up);
    const again = lookUpLinked(api, id(5));
    expect(asked).toEqual([id(5), id(5)]);
    answers[0]?.({ ...message(5), body: "read before" });
    await hung;
    expect(serverState(HOME).linked[id(5)]).toBeUndefined();
    answers[1]?.(message(5));
    await again;
    expect(serverState(HOME).linked[id(5)]).toEqual({ kind: "message", message: message(5) });
    expect(asked).toEqual([id(5), id(5)]);
  });

  it("an edit shows on the card, a delete takes its words away, and leaving the DM makes it one you can't see", async () => {
    const inDm: Message = { ...message(7), room_id: "d1", body: "between us" };
    const { api } = await connected(async (asking) => (asking === id(7) ? inDm : message(5)));
    await lookUpLinked(api, id(5));
    await lookUpLinked(api, id(7));

    arrive(HOME, edit(2));
    expect(bodyOf(serverState(HOME).linked[id(5)])).toBe("changed my mind");

    arrive(HOME, { s: 3, op: "message.delete", d: { id: id(5), room_id: "r-garage" } } as ServerFrame);
    const deleted = serverState(HOME).linked[id(5)];
    expect(deleted?.kind === "message" ? [deleted.message.body, deleted.message.deleted_at !== null] : null).toEqual(["", true]);

    arrive(HOME, { s: 4, op: "dm.remove", d: { room_id: "d1" } } as ServerFrame);
    expect(serverState(HOME).linked[id(7)]).toEqual({ kind: "unseen" });
    // A frame about a message nobody linked to adds nothing.
    arrive(HOME, { s: 5, op: "message.update", d: message(6) } as ServerFrame);
    expect(serverState(HOME).linked[id(6)]).toBeUndefined();
  });

  it("is each window's own, like loaded history, and a fresh ready forgets it", async () => {
    const { api } = await connected(async () => message(5));
    await lookUpLinked(api, id(5));
    expect(snapshotOf(HOME).state.linked).toEqual({});
    adopt(HOME, { state: { ...serverState(HOME), linked: {} }, position: snapshotOf(HOME).position });
    expect(serverState(HOME).linked[id(5)]).toBeDefined();

    const epoch = serverState(HOME).linkedEpoch;
    arrive(HOME, ready({ user: person("u-matt", "Matt") }));
    expect(serverState(HOME).linked).toEqual({});
    expect(serverState(HOME).linkedEpoch).toBe(epoch + 1);
  });

  it("drops a card's answer that comes after signing out, and writes nothing for the server (#993 review, round 5)", async () => {
    let answer: (found: Message) => void = () => undefined;
    const { api } = await connected(() => new Promise<Message>((resolve) => (answer = resolve)));
    const asking = lookUpLinked(api, id(5));
    await disconnect(HOME);
    answer(message(5));
    await asking;
    expect(serverState(HOME).linked[id(5)]).toBeUndefined();
    // Not even a nudge for the cards: there are none, signed out.
    expect(serverState(HOME).linkedEpoch).toBe(0);
  });

  it("a click on a sign-in that's gone asks nothing (#993 review, round 5)", async () => {
    const { api, asked } = await connected(async () => message(5));
    await disconnect(HOME);
    expect(await openLinked(api, id(5))).toBeNull();
    expect(asked).toEqual([]);
  });

  it("a card's answer read before an edit is dropped, and the edit's frame stays (#993 review, round 4)", async () => {
    const { api, asked, letGo } = await heldBack(() => message(5));
    const asking = lookUpLinked(api, id(5));
    arrive(HOME, edit(2));
    // The frame is the message as it is now: the card has it before any answer.
    expect(bodyOf(serverState(HOME).linked[id(5)])).toBe("changed my mind");
    expect(serverState(HOME).linkedAsking).toEqual({});
    // The answer on its way was read before the edit.
    const epoch = serverState(HOME).linkedEpoch;
    letGo();
    await asking;
    expect(bodyOf(serverState(HOME).linked[id(5)])).toBe("changed my mind");
    // The edit is in its place, so the cards aren't asked to ask again.
    expect(serverState(HOME).linkedEpoch).toBe(epoch);
    expect(asked).toEqual([id(5)]);
  });

  it("a card's answer read before a delete is dropped, so its words aren't kept, and the card asks once more and says it was deleted (#993 review, round 5)", async () => {
    let gone = false;
    const { api, asked, letGo } = await heldBack(() => (gone ? { ...message(5), body: "", deleted_at: 9 } : message(5)));
    const asking = lookUpLinked(api, id(5));
    const epoch = serverState(HOME).linkedEpoch;
    arrive(HOME, { s: 2, op: "message.delete", d: { id: id(5), room_id: "r-garage" } } as ServerFrame);
    // The answer on its way was read before the delete.
    letGo();
    gone = true;
    await asking;
    expect(serverState(HOME).linked[id(5)]).toBeUndefined();
    expect(serverState(HOME).linkedEpoch).toBe(epoch + 1);
    // So the cards drawn ask again, once.
    const again = lookUpLinked(api, id(5));
    letGo();
    await again;
    const deleted = serverState(HOME).linked[id(5)];
    expect(deleted?.kind === "message" ? [deleted.message.body, deleted.message.deleted_at !== null] : null).toEqual(["", true]);
    expect(serverState(HOME).linkedEpoch).toBe(epoch + 1);
    expect(asked).toEqual([id(5), id(5)]);
  });

  it("leaving a DM drops every card's answer on its way, and the cards ask once more: one in a room fills in, one in that DM can't be seen (#993 review, round 5)", async () => {
    let left = false;
    const inDm: Message = { ...message(7), room_id: "d1", body: "between us" };
    const { api, asked, letGo, waiting } = await heldBack((asking) => {
      if (asking !== id(7)) return message(5);
      return left ? notFound() : inDm;
    });
    const inRoom = lookUpLinked(api, id(5));
    const inTheDm = lookUpLinked(api, id(7));
    const epoch = serverState(HOME).linkedEpoch;
    arrive(HOME, { s: 2, op: "dm.remove", d: { room_id: "d1" } } as ServerFrame);
    letGo();
    letGo();
    left = true;
    await Promise.all([inRoom, inTheDm]);
    expect(serverState(HOME).linked).toEqual({});
    expect(serverState(HOME).linkedEpoch).toBeGreaterThan(epoch);
    const bumped = serverState(HOME).linkedEpoch;
    // The cards drawn again ask, and what they get is kept.
    const again = [lookUpLinked(api, id(5)), lookUpLinked(api, id(7))];
    while (waiting() > 0) letGo();
    await Promise.all(again);
    expect(serverState(HOME).linked[id(5)]).toEqual({ kind: "message", message: message(5) });
    expect(serverState(HOME).linked[id(7)]).toEqual({ kind: "unseen" });
    // Kept answers ask nobody to ask again.
    expect(serverState(HOME).linkedEpoch).toBe(bumped);
    expect(asked).toEqual([id(5), id(7), id(5), id(7)]);
  });

  it("being added back to a DM before a card's answer comes doesn't leave its link as one you can't see (#993 review)", async () => {
    const inDm: Message = { ...message(7), room_id: "d1", body: "between us" };
    const { api, asked, letGo } = await heldBack(() => inDm);
    const asking = lookUpLinked(api, id(7));
    const epoch = serverState(HOME).linkedEpoch;
    arrive(HOME, { s: 2, op: "dm.remove", d: { room_id: "d1" } } as ServerFrame);
    arrive(HOME, { s: 3, op: "room.create", d: dm("d1", ["u-matt", "u-callie"]) } as ServerFrame);
    // Joining asks the cards to ask again, and so does the answer dropped.
    expect(serverState(HOME).linkedEpoch).toBe(epoch + 1);
    letGo();
    await asking;
    expect(serverState(HOME).linked[id(7)]).toBeUndefined();
    expect(serverState(HOME).linkedEpoch).toBe(epoch + 2);
    // The card asks again, and that answer is kept.
    const again = lookUpLinked(api, id(7));
    letGo();
    await again;
    expect(serverState(HOME).linked[id(7)]).toEqual({ kind: "message", message: inDm });
    expect(asked).toEqual([id(7), id(7)]);
  });

  it("one you couldn't see is forgotten when you're added to a DM, so its card asks again", async () => {
    let inIt = false;
    const inDm: Message = { ...message(7), room_id: "d2", body: "between us" };
    const { api } = await connected(async () => {
      if (!inIt) throw notFound();
      return inDm;
    });
    await lookUpLinked(api, id(7));
    expect(serverState(HOME).linked[id(7)]).toEqual({ kind: "unseen" });
    const epoch = serverState(HOME).linkedEpoch;
    inIt = true;
    arrive(HOME, { s: 2, op: "room.create", d: dm("d2", ["u-matt", "u-sam"]) } as ServerFrame);
    expect(serverState(HOME).linked[id(7)]).toBeUndefined();
    expect(serverState(HOME).linkedEpoch).toBe(epoch + 1);
    await lookUpLinked(api, id(7));
    expect(serverState(HOME).linked[id(7)]).toEqual({ kind: "message", message: inDm });
    // Its name changing is no news.
    arrive(HOME, { s: 3, op: "room.create", d: { ...dm("d2", ["u-matt", "u-sam"]), name: "plans" } } as ServerFrame);
    expect(serverState(HOME).linkedEpoch).toBe(epoch + 1);
  });

  it("a card's answer asked for before a fresh ready isn't kept, and the one asked after is", async () => {
    const { api, asked, letGo } = await heldBack(() => message(5));
    const before = lookUpLinked(api, id(5));
    arrive(HOME, ready({ user: person("u-matt", "Matt"), rooms: [room("r-garage", "garage", null)] }));
    const after = lookUpLinked(api, id(5));
    expect(asked).toEqual([id(5), id(5)]);
    letGo();
    await before;
    // Frames between the two sessions may be missing from it: not kept.
    expect(serverState(HOME).linked[id(5)]).toBeUndefined();
    letGo();
    await after;
    expect(serverState(HOME).linked[id(5)]).toEqual({ kind: "message", message: message(5) });
    expect(asked).toEqual([id(5), id(5)]);
  });

  it("a click on a message a card holds opens it without asking (#993 review, round 4)", async () => {
    const { api, asked } = await connected(async (asking) => {
      if (asking === id(9)) throw notFound();
      return message(5);
    });
    await lookUpLinked(api, id(5));
    await lookUpLinked(api, id(9));
    expect(await openLinked(api, id(5))).toEqual({ kind: "message", message: message(5) });
    expect(await openLinked(api, id(9))).toEqual({ kind: "unseen" });
    expect(asked).toEqual([id(5), id(9)]);
  });

  it("a click with nothing held asks once and uses the answer, whatever came meanwhile, and keeps nothing (#993 review, round 4)", async () => {
    const { api, asked, letGo } = await heldBack((asking) => (asking === id(9) ? notFound() : message(5)));
    const click = openLinked(api, id(5));
    // An edit's frame on its way: no card asked, so there's nothing for it to change.
    arrive(HOME, edit(2));
    letGo();
    expect(await click).toEqual({ kind: "message", message: message(5) });
    const unseen = openLinked(api, id(9));
    letGo();
    expect(await unseen).toEqual({ kind: "unseen" });
    expect(asked).toEqual([id(5), id(9)]);
    expect(serverState(HOME).linked).toEqual({});
    expect(serverState(HOME).linkedAsking).toEqual({});
  });

  it("a click asks once and opens though the connection went down and came back meanwhile (#993 review, round 4)", async () => {
    let asks = 0;
    const answers: ((found: Message) => void)[] = [];
    const { api, asked } = await connected(() => {
      asks += 1;
      // Only the first ask is answered: the server is busy after that.
      return asks === 1 ? new Promise<Message>((resolve) => answers.push(resolve)) : Promise.reject(busy());
    });
    const click = openLinked(api, id(5));
    statusOf(HOME, down);
    statusOf(HOME, up);
    answers[0]?.(message(5));
    expect(await click).toEqual({ kind: "message", message: message(5) });
    expect(asked).toEqual([id(5)]);
  });

  it("a click while a card's ask is out opens what an edit's frame brought, though its own ask fails (#993 review, round 4)", async () => {
    const { api, letGo, waiting } = await heldBack(() => busy());
    const card = lookUpLinked(api, id(5));
    const click = openLinked(api, id(5));
    arrive(HOME, edit(2));
    while (waiting() > 0) letGo();
    await card;
    expect(bodyOf(await click)).toBe("changed my mind");
  });

  it("a click whose ask fails has no answer, and nothing asks again (#993 review, round 4)", async () => {
    vi.useFakeTimers();
    const { api, asked } = await connected(async () => {
      throw busy();
    });
    expect(await openLinked(api, id(5))).toBeNull();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(asked).toEqual([id(5)]);
    expect(serverState(HOME).linked).toEqual({});
  });

  it("a click on a server from before message links gets its 405: nothing is kept, and the next click asks again (#993 review)", async () => {
    const { api, asked } = await connected(async () => {
      throw old();
    });
    expect(await openLinked(api, id(5))).toBe("old");
    expect(serverState(HOME).linked).toEqual({});
    expect(serverState(HOME).linkedAsking).toEqual({});
    expect(await openLinked(api, id(5))).toBe("old");
    expect(asked).toEqual([id(5), id(5)]);
  });
});
