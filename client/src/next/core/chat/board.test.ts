import { describe, expect, it } from "vitest";
import type { Post } from "../../../generated/Post";
import type { User } from "../../../generated/User";
import { serverState } from "../../../lib/gateway";
import { postHead, postRows, quotedTitle } from "./board";

function person(id: string, name: string): User {
  return {
    id,
    username: name.toLowerCase(),
    display_name: name,
    is_host: false,
    is_cohost: false,
    style: { font_key: "inter", weight: 400, italic: false, fill: { kind: "solid", color: "azure" }, effect: "none", msg_font_key: null },
    status: null,
    entrance_sound: null,
    last_seen_at: null,
  };
}

const me = person("u-me", "Robin");
const sam = person("u-sam", "Sam");
const troll = person("u-troll", "Troll");
const NOW = Date.parse("2026-12-03T21:00:00");

function post(id: string, more: Partial<Post> = {}): Post {
  return { id, room_id: "b-guides", title: `post ${id}`, author_id: "u-sam", created_at: NOW - 1000, pinned_at: null, deleted_at: null, newest_id: id, newest_author_id: "u-sam", newest_at: NOW - 1000, cursor: id, ...more };
}

const state = { ...serverState("https://board.example"), me, users: [me, sam, troll], postRead: { m1: "m1", m2: "m2" } };

describe("a board's rows (SPEC §4.21)", () => {
  it("are bold while something in the post is past your place, and never count", () => {
    const rows = postRows([post("m1", { newest_id: "m5", newest_author_id: "u-me" }), post("m2"), post("m3")], state, NOW);
    expect(rows.map((row) => [row.id, row.fresh])).toEqual([
      ["m1", true],
      ["m2", false],
      // A post this window has no place for yet isn't bold on a guess.
      ["m3", false],
    ]);
    expect(rows[0]?.last).toBe(me);
    expect(rows[1]?.last).toBeUndefined();
    expect(rows[0]?.starter).toBe(sam);
  });

  it("don't make anything bold for somebody you blocked, or name them as the last reply", () => {
    const blocked = { ...state, blocked: ["u-troll"] };
    const [row] = postRows([post("m1", { newest_id: "m9", newest_author_id: "u-troll" })], blocked, NOW);
    expect(row?.fresh).toBe(false);
    expect(row?.last).toBeUndefined();
  });

  it("say a deleted opening as a deleted post, still pinned if it was", () => {
    const [row] = postRows([post("m1", { title: "", deleted_at: NOW, pinned_at: NOW })], state, NOW);
    expect(row?.title).toBeNull();
    expect(row?.deleted).toBe(true);
    expect(row?.blocked).toBeNull();
    expect(row?.pinned).toBe(true);
  });

  it("say a post somebody you blocked started as one grey line, with no title, never bold", () => {
    const blocked = { ...state, blocked: ["u-troll"] };
    // Sam replied past your place: a post anybody else started would be bold.
    const [row] = postRows([post("m1", { author_id: "u-troll", title: "Cheap gold here", newest_id: "m9", newest_author_id: "u-sam", pinned_at: NOW })], blocked, NOW);
    expect(row?.title).toBeNull();
    expect(row?.deleted).toBe(false);
    expect(row?.blocked).toBe("A post from Troll, who you blocked");
    expect(row?.fresh).toBe(false);
    expect(JSON.stringify(row)).not.toContain("Cheap gold");
    // It keeps its place among the pinned ones, and its last reply is named as anybody's.
    expect(row?.pinned).toBe(true);
    expect(row?.last).toBe(sam);
  });

  it("say a blocked person's deleted post as a deleted post, as their deleted message is", () => {
    const blocked = { ...state, blocked: ["u-troll"] };
    const [row] = postRows([post("m1", { author_id: "u-troll", title: "", deleted_at: NOW, newest_id: "m9" })], blocked, NOW);
    expect(row?.deleted).toBe(true);
    expect(row?.blocked).toBeNull();
  });
});

describe("a post's header", () => {
  it("is the post as held, from its own answer or its row, and says whether you started it", () => {
    expect(postHead(state, "b-guides", "m1", NOW)).toBeNull();
    const held = { ...state, postHeld: { m1: post("m1", { author_id: "u-me", title: "Raid comps" }) } };
    expect(postHead(held, "b-guides", "m1", NOW)).toMatchObject({ title: "Raid comps", mine: true, pinned: false, starter: me });
    expect(quotedTitle("Raid comps")).toBe("“Raid comps”");
    expect(quotedTitle(null)).toBe("a deleted post");
  });

  it("says the grey line in place of the title of a post somebody you blocked started, and it isn't deleted", () => {
    const held = { ...state, blocked: ["u-troll"], postHeld: { m1: post("m1", { author_id: "u-troll", title: "Cheap gold here" }) } };
    const head = postHead(held, "b-guides", "m1", NOW);
    expect(head).toMatchObject({ title: null, deleted: false, blocked: "A post from Troll, who you blocked", starter: troll, mine: false });
    expect(JSON.stringify(head)).not.toContain("Cheap gold");
  });

  it("names a deleted account that you blocked as one", () => {
    const held = { ...state, blocked: ["u-gone"], deletedUsers: ["u-gone"], postHeld: { m1: post("m1", { author_id: "u-gone" }) } };
    expect(postHead(held, "b-guides", "m1", NOW)?.blocked).toBe("A post from Deleted account, who you blocked");
  });
});
