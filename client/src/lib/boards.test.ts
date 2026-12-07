import { describe, expect, it } from "vitest";
import type { Post } from "../generated/Post";
import { boardOrder, freshList, inNoList, laterPlace, markedName, placeWords, postIsNew, postOf, streamKeyOf, withoutPost, withPage, withPostFrame } from "./boards";

/** An id that sorts like a real one (UUIDv7 compares as time). */
function id(at: number): string {
  return `m${String(at).padStart(6, "0")}`;
}

function post(at: number, newest: number = at, more: Partial<Post> = {}): Post {
  return {
    id: id(at),
    room_id: "b-guides",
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

const ids = (rows: readonly Post[]) => rows.map((row) => row.id);

describe("a room or a board in words (#992)", () => {
  it("puts one # before a room's name, and none before a board's", () => {
    expect(placeWords({ kind: "room", name: "general" })).toBe("#general");
    expect(placeWords({ kind: "room", name: "#music" })).toBe("#music");
    expect(placeWords({ kind: "board", name: "WoW guides" })).toBe("WoW guides");
    expect(placeWords({ kind: "board", name: "#tips" })).toBe("#tips");
  });

  it("drops a room's own # after its # mark, and keeps a board's name whole (#1008)", () => {
    expect(markedName({ kind: "room", name: "general" })).toBe("general");
    expect(markedName({ kind: "room", name: "#music" })).toBe("music");
    expect(markedName({ kind: "room", name: "##music" })).toBe("#music");
    expect(markedName({ kind: "board", name: "#tips" })).toBe("#tips");
  });
});

describe("where a board's messages are kept", () => {
  it("keeps a post's opening and its replies under the post, anything else under its room", () => {
    const base = { id: id(5), room_id: "b-guides" };
    expect(streamKeyOf({ ...base, title: "Raid comps" })).toBe(id(5));
    expect(streamKeyOf({ ...base, post_id: id(1) })).toBe(id(1));
    expect(streamKeyOf({ id: id(5), room_id: "r-general" })).toBe("r-general");
    // A deleted opening keeps its (empty) title, so it stays in its post.
    expect(postOf({ id: id(5), title: "" })).toBe(id(5));
    expect(postOf({ id: id(5) })).toBeNull();
  });
});

describe("a board's one order (SPEC §4.21)", () => {
  it("puts pinned posts first, then newest activity first", () => {
    const rows = [post(1, 9), post(2, 3, { pinned_at: 1 }), post(3, 8), post(4, 4, { pinned_at: 2 })];
    expect(ids([...rows].sort(boardOrder))).toEqual([id(4), id(2), id(1), id(3)]);
  });

  it("knows a deleted post with no replies left is in no list", () => {
    expect(inNoList(post(1, 1, { deleted_at: 5 }))).toBe(true);
    expect(inNoList(post(1, 4, { deleted_at: 5 }))).toBe(false);
  });
});

describe("pages of posts", () => {
  it("holds one row per post, in order, with the place kept apart", () => {
    const list = withPage(freshList(1), [post(3), { ...post(2), read_id: id(2) }, post(1)], 0, 50);
    expect(ids(list.rows)).toEqual([id(3), id(2), id(1)]);
    expect(list.rows[1]?.read_id).toBeUndefined();
    expect(list.end).toBe(true);
    expect(list.next).toBeNull();
  });

  it("pages on with the cursor the server handed back, not the last row now", () => {
    const first = withPage(freshList(1), [post(9), post(8)], 0, 2);
    expect(first.next).toBe("c8");
    expect(first.end).toBe(false);
    // A reply moves post 8 to the top: the last row is another post now,
    // but the next page still starts where the server's page ended.
    const moved = withPostFrame(first, post(8, 20));
    expect(ids(moved.rows)).toEqual([id(8), id(9)]);
    expect(moved.next).toBe("c8");
  });

  it("lets a frame heard while a page was on its way win over the page", () => {
    const list = freshList(1);
    const askedAt = list.frames;
    // While the page is out, post 2 gets a reply and post 3 is deleted whole.
    const heard = withoutPost(withPostFrame(list, post(2, 10)), id(3));
    const after = withPage(heard, [post(3), post(2), post(1)], askedAt, 50);
    expect(ids(after.rows)).toEqual([id(2), id(1)]);
    expect(after.rows[0]?.newest_id).toBe(id(10));
  });

  it("takes a page over a frame heard before it was asked for", () => {
    let list = withPage(freshList(1), [post(2), post(1)], 0, 50);
    list = withPostFrame(list, post(2, 5));
    const askedAt = list.frames;
    const after = withPage(list, [post(2, 7), post(1)], askedAt, 50);
    expect(after.rows.find((row) => row.id === id(2))?.newest_id).toBe(id(7));
  });

  it("doesn't hold a post a frame puts below what's loaded until a page reaches it", () => {
    const list = withPage(freshList(1), [post(9), post(8)], 0, 2);
    // A post nobody has paged to yet gets an edit: it stays below the frontier.
    const edited = withPostFrame(list, post(3, 3, { title: "renamed" }));
    expect(ids(edited.rows)).toEqual([id(9), id(8)]);
    // Its newest reply deleted, a loaded post falls below the frontier too.
    const fell = withPostFrame(list, post(9, 2));
    expect(ids(fell.rows)).toEqual([id(8)]);
    // A reply brings an unloaded post up into what's held.
    const rose = withPostFrame(list, post(3, 12));
    expect(ids(rose.rows)).toEqual([id(3), id(9), id(8)]);
  });

  it("takes a post out when its opening is deleted with no replies left", () => {
    const list = withPage(freshList(1), [post(2), post(1)], 0, 50);
    expect(ids(withPostFrame(list, post(2, 2, { deleted_at: 9, title: "" })).rows)).toEqual([id(1)]);
    // With replies left it stays, as "Deleted post".
    const kept = withPostFrame(list, post(1, 4, { deleted_at: 9, title: "" }));
    expect(ids(kept.rows)).toEqual([id(1), id(2)]);
  });

  it("notes a frame before the first page, for the page", () => {
    const list = freshList(1);
    const noted = withPostFrame(list, post(5));
    expect(noted.rows).toEqual([]);
    const after = withPage(noted, [post(2)], 0, 50);
    expect(ids(after.rows)).toEqual([id(5), id(2)]);
  });
});

describe("your place in a post", () => {
  it("only moves forward, and anything known beats not known", () => {
    expect(laterPlace(undefined, null)).toBeNull();
    expect(laterPlace(null, id(3))).toBe(id(3));
    expect(laterPlace(id(5), id(3))).toBe(id(5));
    expect(laterPlace(id(5), null)).toBe(id(5));
    expect(laterPlace(id(5), undefined)).toBe(id(5));
    expect(laterPlace(id(3), id(5))).toBe(id(5));
  });

  it("makes a post bold while its newest is past your place, and never for somebody blocked", () => {
    expect(postIsNew(post(1, 4), id(3), [])).toBe(true);
    expect(postIsNew(post(1, 4), id(4), [])).toBe(false);
    expect(postIsNew(post(1, 4), null, [])).toBe(true);
    // Not known yet: nothing lights up on a guess.
    expect(postIsNew(post(1, 4), undefined, [])).toBe(false);
    expect(postIsNew(post(1, 4, { newest_author_id: "u-troll" }), id(1), ["u-troll"])).toBe(false);
  });
});
