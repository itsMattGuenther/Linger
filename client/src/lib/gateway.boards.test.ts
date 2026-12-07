/**
 * Boards in the store (SPEC §4.21, PROTOCOL §4, "Posts and replies"): the
 * frames that name a board or a post, each post's history kept under its id,
 * a board's list of posts paging under live frames, and your place in each
 * post. The pure rules for the list are `boards.test.ts`; this is where they
 * meet the frames, the requests, and the answers that come back late.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Message } from "../generated/Message";
import type { Post } from "../generated/Post";
import type { ReadyData } from "../generated/ReadyData";
import type { Room } from "../generated/Room";
import type { ServerFrame } from "../generated/ServerFrame";
import type { User } from "../generated/User";
import { ApiError, type AuthedApi } from "./api";
import { postIsNew } from "./boards";

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: async (): Promise<boolean> => true,
}));

type Handler = (event: { payload: unknown }) => void;
const handlers = new Map<string, Handler>();

vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, handler: Handler): Promise<() => void> => {
    handlers.set(name, handler);
    return () => handlers.delete(name);
  },
}));
vi.mock("./notify", () => ({ considerFrame: () => undefined }));
vi.mock("./sound", () => ({ playKnock: () => false, playSound: () => false }));

const {
  adopt,
  connect,
  deletePost,
  disconnect,
  editTitle,
  enterPost,
  hasNewActivity,
  letGoOfMissed,
  loadMorePosts,
  loadOlder,
  lookUpLinked,
  lookUpPost,
  markPostRead,
  missedIn,
  notePostRead,
  openAround,
  openPosts,
  openRoom,
  pinMessage,
  sendMessage,
  serverState,
  snapshotOf,
  startPost,
  startedTyping,
  typistsIn,
} = await import("./gateway");

const HOME = "https://home.example";
const BOARD = "b-guides";

function id(at: number): string {
  return `m${String(at).padStart(6, "0")}`;
}

function person(userId: string, name: string): User {
  return {
    id: userId,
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

function board(lastMessageId: string | null): Room {
  return { id: BOARD, slug: "guides", name: "guides", topic: null, kind: "board", member_ids: null, position: 1, archived_at: null, last_message_id: lastMessageId };
}

/** A message on the board: an opening when `post` is left out, a reply in `post` otherwise. */
function onBoard(at: number, post?: number, author = "u-sam"): Message {
  return {
    id: id(at),
    room_id: BOARD,
    author_id: author,
    body: `said ${at}`,
    reply_to: null,
    attachments: [],
    reactions: [],
    pinned_at: null,
    edited_at: null,
    deleted_at: null,
    created_at: at,
    ...(post === undefined ? { title: `post ${at}` } : { post_id: id(post) }),
  };
}

function post(at: number, newest: number = at, more: Partial<Post> = {}): Post {
  return {
    id: id(at),
    room_id: BOARD,
    title: `post ${at}`,
    author_id: "u-sam",
    created_at: at,
    pinned_at: null,
    deleted_at: null,
    newest_id: id(newest),
    newest_author_id: "u-sam",
    newest_at: newest,
    cursor: `c${at}`,
    ...more,
  };
}

function ready(data: Partial<ReadyData> = {}): ServerFrame {
  return { s: 1, op: "ready", d: { session_id: "session", user: person("u-matt", "Matt"), users: [person("u-matt", "Matt"), person("u-sam", "Sam")], rooms: [], dms: [], presence: [], ...data } };
}

/** A frame as the test writes it: the sequence number is put on here. */
type Unsequenced = ServerFrame extends infer Frame ? (Frame extends ServerFrame ? Omit<Frame, "s"> : never) : never;

let seq = 1;
function arrive(frame: Unsequenced | ServerFrame): void {
  seq += 1;
  handlers.get("gateway:frame")?.({ payload: { server: HOME, frame: { ...frame, s: seq } } });
}

/** One request the fake server was asked. */
interface Asked {
  method: string;
  path: string;
  body?: unknown;
}

/**
 * An `AuthedApi` whose answers the test writes. `answer` is called for
 * each request; a promise lets a test hold one back while frames arrive.
 */
function fakeApi(answer: (asked: Asked) => unknown): { api: AuthedApi; asked: Asked[] } {
  const asked: Asked[] = [];
  const call = async (method: string, path: string, body?: unknown) => {
    const one = { method, path, body };
    asked.push(one);
    return answer(one);
  };
  const stub = {
    baseUrl: HOME,
    accessToken: async () => ({ token: "t", expiresAt: 0 }),
    get: (path: string) => call("GET", path),
    post: (path: string, body?: unknown) => call("POST", path, body),
    put: (path: string, body?: unknown) => call("PUT", path, body),
    patch: (path: string, body?: unknown) => call("PATCH", path, body),
    delete: (path: string) => call("DELETE", path),
    pinMessage: (messageId: string, pinned: boolean) => call(pinned ? "POST" : "DELETE", `/messages/${messageId}/pin`),
    message: (messageId: string, boards = false) => call("GET", `/messages/${messageId}${boards ? "?boards=true" : ""}`),
  };
  return { api: stub as unknown as AuthedApi, asked };
}

/** A promise and the hand that settles it, for holding an answer back. */
function held<T>(): { promise: Promise<T>; settle: (value: T) => void } {
  let settle: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    settle = resolve;
  });
  return { promise, settle };
}

async function signedIn(answer: (asked: Asked) => unknown, data: Partial<ReadyData> = { boards: [board(id(9))] }) {
  const made = fakeApi(answer);
  await connect(made.api);
  seq = 1;
  arrive(ready(data));
  return made;
}

beforeEach(async () => {
  await disconnect(HOME);
});

describe("a board in ready and room frames", () => {
  it("keeps boards apart from rooms, and knows the session was given them", async () => {
    await signedIn(() => []);
    const state = serverState(HOME);
    expect(state.boards.map((one) => one.id)).toEqual([BOARD]);
    expect(state.rooms).toEqual([]);
    expect(state.boardsOn).toBe(true);
    // The board's newest is known, so its row can be bold.
    expect(state.newest[BOARD]).toBe(id(9));
  });

  it("says nothing of boards for a server that sent none, one from before boards", async () => {
    await signedIn(() => [], {});
    expect(serverState(HOME).boardsOn).toBe(false);
    expect(serverState(HOME).boards).toEqual([]);
  });

  it("puts a board made or changed into the boards, never the rooms", async () => {
    await signedIn(() => []);
    arrive({ op: "room.create", d: { ...board(null), id: "b-recipes", name: "recipes" } });
    arrive({ op: "room.update", d: { ...board(id(9)), name: "WoW guides" } });
    const state = serverState(HOME);
    expect(state.rooms).toEqual([]);
    expect(state.boards.map((one) => one.name).sort()).toEqual(["WoW guides", "recipes"]);
  });
});

describe("a post's history", () => {
  /** A post answering `post=` pages the way the server does: newest first. */
  function history(messages: Message[]) {
    return (asked: Asked) => {
      const url = new URL(`https://x${asked.path}`);
      if (url.pathname.endsWith("/messages") && asked.method === "GET") {
        expect(url.searchParams.get("post")).toBe(id(1));
        return [...messages].reverse();
      }
      if (url.pathname.includes("/posts/")) return { ...post(1, 3), read_id: id(2) };
      return undefined;
    };
  }

  it("is asked for with the post, and kept under its id", async () => {
    const { api, asked } = await signedIn(history([onBoard(1), onBoard(2, 1), onBoard(3, 1)]));
    await openRoom(api, { board: BOARD, post: id(1) });
    expect(asked[0]?.path).toBe(`/rooms/${BOARD}/messages?post=${id(1)}&limit=100`);
    expect(serverState(HOME).streams[id(1)]?.messages.map((one) => one.id)).toEqual([id(1), id(2), id(3)]);
    expect(serverState(HOME).streams[BOARD]).toBeUndefined();
  });

  it("takes a reply into its post, and a reply in another post nowhere", async () => {
    const { api } = await signedIn(history([onBoard(1)]));
    await openRoom(api, { board: BOARD, post: id(1) });
    arrive({ op: "message.create", d: onBoard(10, 1) });
    arrive({ op: "message.create", d: onBoard(11, 5) });
    expect(serverState(HOME).streams[id(1)]?.messages.map((one) => one.id)).toEqual([id(1), id(10)]);
    // The board's row lights for both: somebody else wrote them.
    expect(serverState(HOME).newest[BOARD]).toBe(id(11));
  });

  it("shows a deleted message in its post, though the frame names only the board", async () => {
    const { api } = await signedIn(history([onBoard(1), onBoard(2, 1)]));
    await openRoom(api, { board: BOARD, post: id(1) });
    arrive({ op: "message.delete", d: { id: id(1), room_id: BOARD } });
    const opening = serverState(HOME).streams[id(1)]?.messages[0];
    expect(opening?.deleted_at).not.toBeNull();
    expect(opening?.title).toBe("");
  });

  it("reads further back in the post with the post named", async () => {
    const many = Array.from({ length: 100 }, (_, at) => onBoard(at + 100, 1));
    const { api, asked } = await signedIn(history(many));
    await openRoom(api, { board: BOARD, post: id(1) });
    await loadOlder(api, { board: BOARD, post: id(1) });
    expect(asked[1]?.path).toBe(`/rooms/${BOARD}/messages?post=${id(1)}&limit=100&before=${id(100)}`);
  });

  it("opens around a message in the post", async () => {
    const { api, asked } = await signedIn(history([onBoard(1), onBoard(2, 1)]));
    await openAround(api, { board: BOARD, post: id(1) }, id(1));
    expect(asked[0]?.path).toBe(`/rooms/${BOARD}/messages?post=${id(1)}&around=${id(1)}&limit=100`);
    expect(serverState(HOME).streams[id(1)]?.messages.map((one) => one.id)).toEqual([id(1), id(2)]);
  });

  it("sends a reply with its post, shows it at once, and keeps it in the post", async () => {
    const answer = held<Message>();
    const { api, asked } = await signedIn((one) => (one.method === "POST" ? answer.promise : history([onBoard(1)])(one)));
    await openRoom(api, { board: BOARD, post: id(1) });
    const sending = sendMessage(api, { board: BOARD, post: id(1) }, "me too", id(1));
    const post = asked.find((one) => one.method === "POST");
    expect(post?.path).toBe(`/rooms/${BOARD}/messages`);
    expect(post?.body).toMatchObject({ body: "me too", post_id: id(1), reply_to: id(1) });
    // The stand-in is in the post while the server thinks.
    expect(serverState(HOME).streams[id(1)]?.pending).toHaveLength(1);
    // The frame comes first: it swaps the stand-in, as in a room.
    const mine = { ...onBoard(20, 1, "u-matt"), body: "me too", reply_to: id(1) };
    arrive({ op: "message.create", d: mine });
    expect(serverState(HOME).streams[id(1)]?.pending).toHaveLength(0);
    answer.settle(mine);
    await sending;
    expect(serverState(HOME).streams[id(1)]?.messages.map((one) => one.id)).toEqual([id(1), id(20)]);
  });

  it("puts an edit, a title change and a pin into the post's history", async () => {
    const { api } = await signedIn((one) => {
      if (one.method === "PATCH") return { ...onBoard(1), title: "renamed", edited_at: 5 };
      if (one.path.endsWith("/pin")) return { ...onBoard(1), pinned_at: 6 };
      return history([onBoard(1)])(one);
    });
    await openRoom(api, { board: BOARD, post: id(1) });
    await editTitle(api, id(1), "renamed");
    expect(serverState(HOME).streams[id(1)]?.messages[0]?.title).toBe("renamed");
    await pinMessage(api, onBoard(1), true);
    expect(serverState(HOME).streams[id(1)]?.messages[0]?.pinned_at).toBe(6);
  });
});

describe("your own words on a board", () => {
  it("never light the board's row, and move the board's place with nothing else new (#990)", async () => {
    const { asked } = await signedIn(() => undefined);
    arrive({ op: "read.update", d: { room_id: BOARD, last_read_id: id(9) } });
    arrive({ op: "message.create", d: onBoard(12, 3, "u-matt") });
    const state = serverState(HOME);
    expect(hasNewActivity(state, BOARD)).toBe(false);
    expect(state.postRead[id(3)]).toBe(id(12));
    // The server moves only your place in the post. Left where it was, the
    // board's place would be behind its newest message (yours) after a restart.
    expect(state.read[BOARD]).toBe(id(12));
    expect(asked.filter((one) => one.method === "PUT")).toEqual([
      { method: "PUT", path: `/rooms/${BOARD}/read`, body: { last_read_id: id(12) } },
    ]);
  });

  it("leave the board's place alone while something else on it is new", async () => {
    const { asked } = await signedIn(() => undefined);
    arrive({ op: "read.update", d: { room_id: BOARD, last_read_id: id(9) } });
    arrive({ op: "message.create", d: onBoard(10, 3) });
    arrive({ op: "message.create", d: onBoard(12, 3, "u-matt") });
    const state = serverState(HOME);
    expect(state.read[BOARD]).toBe(id(9));
    expect(hasNewActivity(state, BOARD)).toBe(true);
    expect(asked.filter((one) => one.method === "PUT" && one.path === `/rooms/${BOARD}/read`)).toEqual([]);
  });

  it("from somebody blocked don't light the board's row", async () => {
    await signedIn(() => []);
    arrive({ op: "read.update", d: { room_id: BOARD, last_read_id: id(9) } });
    // Blocked is the owner's to share; this window takes it as told.
    const snapshot = snapshotOf(HOME);
    adopt(HOME, { ...snapshot, state: { ...snapshot.state, blocked: ["u-sam"] } });
    arrive({ op: "message.create", d: onBoard(12, 3) });
    expect(hasNewActivity(serverState(HOME), BOARD)).toBe(false);
  });
});

describe("typing in a post", () => {
  it("is heard in that post, and said with the post named", async () => {
    const { api } = await signedIn(() => []);
    arrive({ op: "typing", d: { room_id: BOARD, user_id: "u-sam", post_id: id(1) } });
    expect(typistsIn(serverState(HOME), id(1), Date.now())).toEqual(["u-sam"]);
    expect(typistsIn(serverState(HOME), BOARD, Date.now())).toEqual([]);
    // A reply from them ends their typing in that post.
    arrive({ op: "message.create", d: onBoard(20, 1) });
    expect(typistsIn(serverState(HOME), id(1), Date.now())).toEqual([]);
    startedTyping(api, { board: BOARD, post: id(1) });
  });
});

describe("a board's list of posts", () => {
  function pages(byCursor: Record<string, Post[] | Promise<Post[]>>) {
    return (asked: Asked) => {
      const url = new URL(`https://x${asked.path}`);
      if (!url.pathname.endsWith("/posts")) return undefined;
      return byCursor[url.searchParams.get("before") ?? ""] ?? [];
    };
  }

  it("pages with the server's cursor and keeps each place apart", async () => {
    const first = Array.from({ length: 50 }, (_, at) => ({ ...post(200 - at), read_id: at === 0 ? id(150) : null }));
    const { api, asked } = await signedIn(pages({ "": first, c151: [post(10)] }));
    await openPosts(api, BOARD);
    expect(asked[0]?.path).toBe(`/rooms/${BOARD}/posts?limit=50`);
    const list = serverState(HOME).posts[BOARD];
    expect(list?.rows).toHaveLength(50);
    expect(list?.end).toBe(false);
    expect(serverState(HOME).postRead[id(200)]).toBe(id(150));
    expect(serverState(HOME).postRead[id(199)]).toBeNull();
    await loadMorePosts(api, BOARD);
    expect(asked[1]?.path).toBe(`/rooms/${BOARD}/posts?limit=50&before=c151`);
    expect(serverState(HOME).posts[BOARD]?.rows).toHaveLength(51);
    expect(serverState(HOME).posts[BOARD]?.end).toBe(true);
  });

  it("lets post.update heard while the first page is out win, and keeps the place held", async () => {
    const page = held<Post[]>();
    const { api } = await signedIn(pages({ "": page.promise }));
    const opening = openPosts(api, BOARD);
    arrive({ op: "post.update", d: post(1, 30) });
    arrive({ op: "post.delete", d: { id: id(2), room_id: BOARD } });
    page.settle([{ ...post(2), read_id: id(2) }, { ...post(1), read_id: id(1) }]);
    await opening;
    const state = serverState(HOME);
    expect(state.posts[BOARD]?.rows.map((row) => row.id)).toEqual([id(1)]);
    expect(state.posts[BOARD]?.rows[0]?.newest_id).toBe(id(30));
    // The deleted post's place isn't taken from the page that still had it.
    expect(state.postRead[id(2)]).toBeUndefined();
    expect(state.postRead[id(1)]).toBe(id(1));
  });

  it("moves a row on post.update, keeping your place, and takes it out on post.delete", async () => {
    const { api } = await signedIn(pages({ "": [{ ...post(3), read_id: id(3) }, post(2), post(1)] }));
    await openPosts(api, BOARD);
    arrive({ op: "post.update", d: post(1, 40) });
    expect(serverState(HOME).posts[BOARD]?.rows.map((row) => row.id)).toEqual([id(1), id(3), id(2)]);
    expect(serverState(HOME).postRead[id(3)]).toBe(id(3));
    arrive({ op: "post.delete", d: { id: id(3), room_id: BOARD } });
    expect(serverState(HOME).posts[BOARD]?.rows.map((row) => row.id)).toEqual([id(1), id(2)]);
  });

  it("starts over after a fresh ready, and isn't carried to another window", async () => {
    const { api } = await signedIn(pages({ "": [post(1)] }));
    await openPosts(api, BOARD);
    expect(snapshotOf(HOME).state.posts).toEqual({});
    arrive(ready({ boards: [board(id(9))], session_id: "again" }));
    expect(serverState(HOME).posts[BOARD]).toBeUndefined();
  });

  it("offers to try again when a page doesn't come", async () => {
    const { api } = await signedIn(() => {
      throw new Error("offline");
    });
    await openPosts(api, BOARD);
    expect(serverState(HOME).posts[BOARD]?.failed).toBe(true);
  });

  it("asks again for a later page that didn't come, keeping the pages held (Try again)", async () => {
    const first = Array.from({ length: 50 }, (_, at) => post(200 - at));
    let offline = true;
    const { api, asked } = await signedIn((one) => {
      const url = new URL(`https://x${one.path}`);
      if (url.searchParams.get("before") === null) return first;
      if (offline) throw new Error("offline");
      return [post(10)];
    });
    await openPosts(api, BOARD);
    await loadMorePosts(api, BOARD);
    expect(serverState(HOME).posts[BOARD]?.failed).toBe(true);
    offline = false;
    // Try again is openPosts, as the list's button calls it.
    await openPosts(api, BOARD);
    expect(asked.map((one) => one.path)).toEqual([`/rooms/${BOARD}/posts?limit=50`, `/rooms/${BOARD}/posts?limit=50&before=c151`, `/rooms/${BOARD}/posts?limit=50&before=c151`]);
    const list = serverState(HOME).posts[BOARD];
    expect(list?.failed).toBe(false);
    expect(list?.rows).toHaveLength(51);
  });

  it("says a jump on the board couldn't find its message, held or not yet, until it's let go of or a fresh ready (#1006)", async () => {
    const { api, asked } = await signedIn(pages({ "": [post(1)] }));
    // Not held yet: the list opens, saying so.
    await openPosts(api, BOARD, id(7));
    expect(serverState(HOME).posts[BOARD]?.rows).toHaveLength(1);
    expect(missedIn(serverState(HOME), BOARD)).toBe(true);
    letGoOfMissed(HOME, BOARD);
    expect(missedIn(serverState(HOME), BOARD)).toBe(false);
    expect(serverState(HOME).posts[BOARD]?.rows).toHaveLength(1);
    // Held: it says so without asking again.
    await openPosts(api, BOARD, id(8));
    expect(asked).toHaveLength(1);
    expect(serverState(HOME).posts[BOARD]?.missed).toBe(id(8));
    // A fresh ready lets go of the list, and what it said.
    arrive(ready({ boards: [board(id(9))], session_id: "again" }));
    expect(missedIn(serverState(HOME), BOARD)).toBe(false);
  });

  it("keeps saying a jump missed as a list whose first page didn't come starts again (#1006)", async () => {
    let offline = true;
    const { api } = await signedIn(() => {
      if (offline) throw new Error("offline");
      return [post(1)];
    });
    await openPosts(api, BOARD, id(7));
    expect(serverState(HOME).posts[BOARD]?.failed).toBe(true);
    offline = false;
    // Try again, as the list's button calls it.
    await openPosts(api, BOARD);
    expect(serverState(HOME).posts[BOARD]?.rows).toHaveLength(1);
    expect(missedIn(serverState(HOME), BOARD)).toBe(true);
  });

  it("makes a post somebody else starts bold from its opening, whatever lands before its post.update", async () => {
    const { api } = await signedIn(pages({ "": [{ ...post(3), read_id: id(3) }] }));
    await openPosts(api, BOARD);
    const fresh = (at: number) => {
      const state = serverState(HOME);
      const row = state.posts[BOARD]?.rows.find((one) => one.id === id(at));
      return row !== undefined && postIsNew(row, state.postRead[id(at)], state.blocked);
    };
    // Sam starts a post, somebody replies before the server says so in post.update.
    arrive({ op: "message.create", d: onBoard(20) });
    arrive({ op: "message.create", d: onBoard(21, 20) });
    arrive({ op: "post.update", d: post(20, 21) });
    expect(serverState(HOME).postRead[id(20)]).toBeNull();
    expect(fresh(20)).toBe(true);
    // Your own post is read, as you wrote it.
    arrive({ op: "message.create", d: onBoard(30, undefined, "u-matt") });
    arrive({ op: "post.update", d: post(30, 30, { author_id: "u-matt", newest_author_id: "u-matt" }) });
    expect(serverState(HOME).postRead[id(30)]).toBe(id(30));
    expect(fresh(30)).toBe(false);
    // A post.update alone never sets a place: an older post pinned, or one
    // whose opening this window never heard.
    arrive({ op: "post.update", d: post(5, 5, { pinned_at: 50 }) });
    arrive({ op: "post.update", d: post(40) });
    expect(serverState(HOME).postRead[id(5)]).toBeUndefined();
    expect(serverState(HOME).postRead[id(40)]).toBeUndefined();
    // A place already known is never replaced.
    arrive({ op: "post.update", d: post(3, 3, { title: "Renamed" }) });
    expect(serverState(HOME).postRead[id(3)]).toBe(id(3));
  });
});

describe("a post deleted whole", () => {
  it("shows every message held as deleted, and says the post is gone", async () => {
    const { api } = await signedIn((asked) => (asked.method === "GET" ? [onBoard(2, 1), onBoard(1)] : undefined));
    await openRoom(api, { board: BOARD, post: id(1) });
    arrive({ op: "typing", d: { room_id: BOARD, user_id: "u-sam", post_id: id(1) } });
    arrive({ op: "post.delete", d: { id: id(1), room_id: BOARD } });
    const state = serverState(HOME);
    expect(state.streams[id(1)]?.messages.every((one) => one.deleted_at !== null && one.body === "")).toBe(true);
    expect(state.postsGone[id(1)]).toBe(true);
    expect(typistsIn(state, id(1), Date.now())).toEqual([]);
  });

  it("is asked of the server, then folded in at once", async () => {
    const { api, asked } = await signedIn(() => undefined);
    await deletePost(api, BOARD, id(1));
    expect(asked[0]).toMatchObject({ method: "DELETE", path: `/rooms/${BOARD}/posts/${id(1)}` });
    expect(serverState(HOME).postsGone[id(1)]).toBe(true);
  });

  it("keeps a page that was on the wire when it went from bringing its words back", async () => {
    const page = held<Message[]>();
    const { api } = await signedIn(() => page.promise);
    const opening = openRoom(api, { board: BOARD, post: id(1) });
    arrive({ op: "post.delete", d: { id: id(1), room_id: BOARD } });
    page.settle([onBoard(2, 1), onBoard(1)]);
    await opening;
    const messages = serverState(HOME).streams[id(1)]?.messages ?? [];
    expect(messages.map((one) => one.id)).toEqual([id(1), id(2)]);
    expect(messages.every((one) => one.deleted_at !== null && one.body === "" && one.title !== "post 1")).toBe(true);
  });

  it("stays out of its board's list when a change to it comes after the delete", async () => {
    const { api } = await signedIn((asked) => (asked.path.includes("/posts") ? [post(3), post(2)] : undefined));
    await openPosts(api, BOARD);
    arrive({ op: "post.delete", d: { id: id(2), room_id: BOARD } });
    arrive({ op: "post.update", d: post(2, 10) });
    expect(serverState(HOME).posts[BOARD]?.rows.map((row) => row.id)).toEqual([id(3)]);
    expect(serverState(HOME).newest[id(2)]).toBeUndefined();
  });

  it("keeps its words gone when an edit or a reply made before the delete comes after it", async () => {
    const { api } = await signedIn((asked) => (asked.method === "GET" ? [onBoard(2, 1), onBoard(1)] : undefined));
    await openRoom(api, { board: BOARD, post: id(1) });
    arrive({ op: "post.delete", d: { id: id(1), room_id: BOARD } });
    arrive({ op: "message.update", d: { ...onBoard(2, 1), body: "edited just before", edited_at: 5 } });
    arrive({ op: "message.create", d: onBoard(3, 1) });
    const messages = serverState(HOME).streams[id(1)]?.messages ?? [];
    expect(messages.map((one) => one.id)).toEqual([id(1), id(2)]);
    expect(messages.every((one) => one.deleted_at !== null && one.body === "")).toBe(true);
  });

  it("keeps a post looked up after its delete as gone", async () => {
    const answer = held<Post>();
    const { api } = await signedIn(() => answer.promise);
    const looking = lookUpPost(api, BOARD, id(1));
    arrive({ op: "post.delete", d: { id: id(1), room_id: BOARD } });
    answer.settle({ ...post(1), read_id: id(1) });
    expect(await looking).toBeNull();
    expect(serverState(HOME).postHeld[id(1)]).toBeUndefined();
  });

  it("keeps a change heard while it's looked up over the older answer", async () => {
    const answer = held<Post>();
    const { api } = await signedIn(() => answer.promise);
    const looking = lookUpPost(api, BOARD, id(1));
    arrive({ op: "post.update", d: post(1, 4, { title: "Raid comps, Thursday", pinned_at: 50 }) });
    // Another post's change, held by nobody here, isn't kept.
    arrive({ op: "post.update", d: post(2, 5) });
    answer.settle({ ...post(1), read_id: id(1) });
    await looking;
    const state = serverState(HOME);
    expect(state.postHeld[id(1)]).toMatchObject({ title: "Raid comps, Thursday", pinned_at: 50, newest_id: id(4) });
    expect(state.postHeld[id(2)]).toBeUndefined();
    expect(state.postAsking).toEqual({});
    expect(state.postRead[id(1)]).toBe(id(1));
  });

  it("is kept as gone when the server says it isn't there", async () => {
    const { api } = await signedIn(() => {
      throw new ApiError(404, { code: "NOT_FOUND", message: "Not found.", retry_after_ms: null });
    });
    expect(await lookUpPost(api, BOARD, id(1))).toBeNull();
    expect(serverState(HOME).postsGone[id(1)]).toBe(true);
  });
});

describe("a link to a post or a reply (#991)", () => {
  /** A server answering `GET /messages/:id` from `messages`, by id, and counting the asks. */
  const answering = (messages: Message[]) => (asked: Asked) => {
    const found = messages.find((one) => asked.path.startsWith(`/messages/${one.id}`));
    if (asked.method !== "GET" || found === undefined) throw new ApiError(503, { code: "INTERNAL", message: "The server is busy.", retry_after_ms: null });
    return found;
  };
  const linkAsks = (asked: Asked[]) => asked.filter((one) => one.path.startsWith("/messages/")).map((one) => one.path);

  it("a reply's card asks about its post's opening too, once, with boards=true, and a post's card asks nothing more", async () => {
    const { api, asked } = await signedIn(answering([onBoard(1), onBoard(2, 1)]));
    await Promise.all([lookUpLinked(api, id(2)), lookUpLinked(api, id(2))]);
    expect(linkAsks(asked)).toEqual([`/messages/${id(2)}?boards=true`, `/messages/${id(1)}?boards=true`]);
    // Held now: the post's own card and the reply's drawn again ask nothing.
    await lookUpLinked(api, id(1));
    await lookUpLinked(api, id(2));
    expect(linkAsks(asked)).toHaveLength(2);
    const linked = serverState(HOME).linked;
    expect(linked[id(1)]).toEqual({ kind: "message", message: onBoard(1) });
    expect(linked[id(2)]).toEqual({ kind: "message", message: onBoard(2, 1) });
  });

  it("a reply held whose post's opening wasn't answered asks for it when its card is drawn again, and not before", async () => {
    vi.useFakeTimers();
    try {
      let reachable = false;
      const { api, asked } = await signedIn((one) => {
        if (one.path.startsWith(`/messages/${id(1)}`) && !reachable) throw new ApiError(503, { code: "INTERNAL", message: "The server is busy.", retry_after_ms: null });
        return answering([onBoard(1), onBoard(2, 1)])(one);
      });
      await lookUpLinked(api, id(2));
      expect(serverState(HOME).linked[id(1)]).toBeUndefined();
      await vi.advanceTimersByTimeAsync(600_000);
      expect(linkAsks(asked)).toHaveLength(2);
      reachable = true;
      await lookUpLinked(api, id(2));
      expect(linkAsks(asked)).toEqual([`/messages/${id(2)}?boards=true`, `/messages/${id(1)}?boards=true`, `/messages/${id(1)}?boards=true`]);
      expect(serverState(HOME).linked[id(1)]).toEqual({ kind: "message", message: onBoard(1) });
    } finally {
      vi.useRealTimers();
    }
  });

  it("follows a post_id one step only: a message naming itself as its post, or two naming each other, are asked about once each", async () => {
    const { api, asked } = await signedIn(answering([onBoard(3, 3), onBoard(4, 5), onBoard(5, 4)]));
    await lookUpLinked(api, id(3));
    await lookUpLinked(api, id(3));
    expect(linkAsks(asked)).toEqual([`/messages/${id(3)}?boards=true`]);
    await lookUpLinked(api, id(4));
    await lookUpLinked(api, id(5));
    await lookUpLinked(api, id(4));
    expect(linkAsks(asked)).toEqual([`/messages/${id(3)}?boards=true`, `/messages/${id(4)}?boards=true`, `/messages/${id(5)}?boards=true`]);
  });

  it("keeps a post's new title, and a post deleted whole leaves its post and its replies deleted", async () => {
    const { api } = await signedIn(answering([onBoard(1), onBoard(2, 1)]));
    await lookUpLinked(api, id(2));
    arrive({ op: "message.update", d: { ...onBoard(1), title: "Raid comps, Thursday", edited_at: 5 } });
    const retitled = serverState(HOME).linked[id(1)];
    expect(retitled?.kind === "message" ? retitled.message.title : null).toBe("Raid comps, Thursday");
    arrive({ op: "post.delete", d: { id: id(1), room_id: BOARD } });
    for (const one of [id(1), id(2)]) {
      const gone = serverState(HOME).linked[one];
      expect(gone?.kind === "message" ? [gone.message.deleted_at !== null, gone.message.body, gone.message.title ?? ""] : null).toEqual([true, "", ""]);
    }
  });
});

describe("your place in a post", () => {
  it("moves forward only, by read.update with the post, never the board's", async () => {
    await signedIn(() => []);
    arrive({ op: "read.update", d: { room_id: BOARD, last_read_id: id(5), post_id: id(1) } });
    arrive({ op: "read.update", d: { room_id: BOARD, last_read_id: id(3), post_id: id(1) } });
    expect(serverState(HOME).postRead[id(1)]).toBe(id(5));
    expect(serverState(HOME).read[BOARD]).toBeUndefined();
  });

  it("is told to the server once per five seconds, the newest place each time", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", globalThis);
    try {
      const { api, asked } = await signedIn(() => undefined);
      markPostRead(api, BOARD, id(1), id(3));
      markPostRead(api, BOARD, id(1), id(4));
      markPostRead(api, BOARD, id(1), id(6));
      const puts = () => asked.filter((one) => one.method === "PUT");
      expect(puts()).toEqual([{ method: "PUT", path: `/rooms/${BOARD}/posts/${id(1)}/read`, body: { last_read_id: id(3) } }]);
      vi.advanceTimersByTime(5_000);
      expect(puts()[1]?.body).toEqual({ last_read_id: id(6) });
      // Already told, nothing new: nothing sent.
      vi.advanceTimersByTime(5_000);
      markPostRead(api, BOARD, id(1), id(5));
      expect(puts()).toHaveLength(2);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it("is told to the server again as the window reading the post reads further", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", globalThis);
    try {
      const { api, asked } = await signedIn(() => undefined);
      const puts = () => asked.filter((one) => one.method === "PUT").map((one) => one.body);
      // As the list window's own pane reads: its place moves first, then the
      // owner is asked to tell the server, in the same window.
      notePostRead(HOME, id(1), id(3));
      markPostRead(api, BOARD, id(1), id(3));
      expect(puts()).toEqual([{ last_read_id: id(3) }]);
      vi.advanceTimersByTime(5_000);
      notePostRead(HOME, id(1), id(6));
      markPostRead(api, BOARD, id(1), id(6));
      expect(puts()).toEqual([{ last_read_id: id(3) }, { last_read_id: id(6) }]);
      // The same place again: the server has it.
      vi.advanceTimersByTime(5_000);
      markPostRead(api, BOARD, id(1), id(6));
      expect(puts()).toHaveLength(2);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it("pins the line where your place was on the way in", async () => {
    const { api } = await signedIn(() => ({ ...post(1, 9), read_id: id(4) }));
    await lookUpPost(api, BOARD, id(1));
    enterPost(HOME, id(1));
    expect(serverState(HOME).leftOff[id(1)]).toBe(id(4));
    expect(serverState(HOME).postHeld[id(1)]?.read_id).toBeUndefined();
  });

  it("is where a post you start puts you", async () => {
    const { api, asked } = await signedIn(() => onBoard(30, undefined, "u-matt"));
    const opening = await startPost(api, BOARD, "Raid comps", "Thursday", [], "nonce-1");
    expect(asked[0]).toMatchObject({ method: "POST", path: `/rooms/${BOARD}/messages`, body: { title: "Raid comps", body: "Thursday", reply_to: null, nonce: "nonce-1" } });
    expect(opening.id).toBe(id(30));
    expect(serverState(HOME).postRead[id(30)]).toBe(id(30));
  });
});
