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
    expect(row?.pinned).toBe(true);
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
});
