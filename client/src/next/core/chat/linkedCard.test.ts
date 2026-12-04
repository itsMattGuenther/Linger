import { describe, expect, it } from "vitest";
import type { Message } from "../../../generated/Message";
import type { Room } from "../../../generated/Room";
import type { User } from "../../../generated/User";
import { type LinkedPlace, linkedCardWords } from "./linkedCard";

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

function conversation(id: string, kind: "room" | "dm", slug: string, members: string[] | null = null): Room {
  return { id, slug, name: slug, topic: null, kind, member_ids: members, position: 0, archived_at: null, last_message_id: null };
}

function said(body: string, more: Partial<Message> = {}): Message {
  return {
    id: "0193f5a1b2c37d4e8f90a1b2c3d4e5f6",
    room_id: "r-general",
    author_id: "u-sam",
    body,
    reply_to: null,
    attachments: [],
    reactions: [],
    pinned_at: null,
    edited_at: null,
    deleted_at: null,
    created_at: 1,
    ...more,
  };
}

const place: LinkedPlace = {
  me: "u-eli",
  users: [person("u-sam", "Sam"), person("u-eli", "Eli")],
  conversations: [conversation("r-general", "room", "general"), conversation("d1", "dm", "dm-d1", ["u-sam", "u-eli"])],
  blocked: new Set(),
};

describe("a message's link as a card (#993)", () => {
  it("says the first line, and who wrote it and where", () => {
    const words = linkedCardWords({ kind: "message", message: said("the plan is **on** the board\nand more") }, place, "linger.example");
    expect(words).toEqual({
      title: "the plan is on the board and more",
      where: "Sam in #general",
      label: "Sam: the plan is on the board and more, in #general",
      quiet: false,
    });
  });

  it("names a DM by who's in it, and yours with somebody as yours", () => {
    const theirs = linkedCardWords({ kind: "message", message: said("between us", { room_id: "d1" }) }, place, "linger.example");
    expect(theirs?.where).toBe("Sam in your DM");
    const mine = linkedCardWords({ kind: "message", message: said("between us", { room_id: "d1", author_id: "u-eli" }) }, place, "linger.example");
    expect(mine?.where).toBe("Eli in a DM with Sam");
  });

  it("says a deleted message was deleted, and where, and nothing it said", () => {
    const words = linkedCardWords({ kind: "message", message: said("", { deleted_at: 5 }) }, place, "linger.example");
    expect(words).toEqual({ title: "This message was deleted", where: "in #general", label: "This message was deleted, in #general", quiet: true });
  });

  it("keeps the words of somebody you blocked to themselves", () => {
    const words = linkedCardWords({ kind: "message", message: said("you won't see this") }, { ...place, blocked: new Set(["u-sam"]) }, "linger.example");
    expect(words?.title).toBe("From Sam, who you blocked");
    expect(JSON.stringify(words)).not.toContain("see this");
  });

  it("is drawn as the plain link it is for a message you can't see", () => {
    expect(linkedCardWords({ kind: "unseen" }, place, "linger.example")).toBeNull();
  });

  it("says only the server's address until the server answers", () => {
    expect(linkedCardWords(undefined, place, "linger.example")).toEqual({ title: "A message", where: "linger.example", label: "A message, linger.example", quiet: true });
  });

  it("a message with only a file says so", () => {
    const file = { id: "f1", filename: "a.png", mime: "image/png", size_bytes: 1, url: "/x", width: null, height: null, duration_ms: null, blurhash: null, poster_url: null, starred_at: null, uploader_id: "u-sam", created_at: 1 };
    const words = linkedCardWords({ kind: "message", message: said("", { attachments: [file] }) }, place, "linger.example");
    expect(words?.title).toBe("a file");
  });
});

describe("a post's or a reply's link as a card (#991)", () => {
  const board: Room = { ...conversation("b-guides", "room", "wow-guides"), kind: "board", name: "WoW guides" };
  const onBoard: LinkedPlace = { ...place, conversations: [...place.conversations, board] };
  const POST = "0193f5a1b2c37d4e8f90a1b2c3d4e500";
  const opening = (more: Partial<Message> = {}) => said("Start with the first boss.", { id: POST, room_id: "b-guides", title: "WoW dungeon guides", ...more });
  const reply = (body: string, more: Partial<Message> = {}) => said(body, { room_id: "b-guides", post_id: POST, ...more });
  /** The board, with the post's opening held as its card's ask left it. */
  const holding = (held: Message): LinkedPlace => ({ ...onBoard, linked: { [POST]: { kind: "message", message: held } } });
  const picture = { id: "f1", filename: "map.png", mime: "image/png", size_bytes: 1, url: "/objects/map", display_url: "/objects/map-960", width: 4, height: 3, duration_ms: null, blurhash: null, poster_url: null, starred_at: null, uploader_id: "u-sam", created_at: 1 };

  it("says a post by its title, who started it, and the board, with the board's mark", () => {
    expect(linkedCardWords({ kind: "message", message: opening() }, onBoard, "linger.example")).toEqual({
      title: "WoW dungeon guides",
      where: "Sam in WoW guides",
      label: "A post by Sam: WoW dungeon guides, in WoW guides",
      quiet: false,
      board: true,
    });
  });

  it("says a reply by its first line, and names its post and the board once the post's opening is held", () => {
    const words = linkedCardWords({ kind: "message", message: reply("Bring fire resistance.") }, holding(opening()), "linger.example");
    expect(words).toEqual({
      title: "Bring fire resistance.",
      where: "Sam in “WoW dungeon guides” on WoW guides",
      label: "A reply by Sam: Bring fire resistance., in “WoW dungeon guides” on WoW guides",
      quiet: false,
      board: true,
    });
  });

  it("names only the board while the reply's post isn't known, or can't be", () => {
    expect(linkedCardWords({ kind: "message", message: reply("Bring fire resistance.") }, onBoard, "linger.example")?.where).toBe("Sam in WoW guides");
    const unseen: LinkedPlace = { ...onBoard, linked: { [POST]: { kind: "unseen" } } };
    expect(linkedCardWords({ kind: "message", message: reply("Bring fire resistance.") }, unseen, "linger.example")?.where).toBe("Sam in WoW guides");
  });

  it("says a reply is in a deleted post once the post's opening is deleted, and never an empty title", () => {
    const gone = holding(opening({ body: "", title: "", deleted_at: 7 }));
    const words = linkedCardWords({ kind: "message", message: reply("Still useful.") }, gone, "linger.example");
    expect(words?.where).toBe("Sam in a deleted post on WoW guides");
    expect(JSON.stringify(words)).not.toContain("“”");
  });

  it("says plainly that a post or a reply was deleted, and where, and nothing it said", () => {
    const post = linkedCardWords({ kind: "message", message: opening({ body: "", title: "", deleted_at: 7 }) }, onBoard, "linger.example");
    expect(post).toEqual({ title: "This post was deleted", where: "in WoW guides", label: "This post was deleted, in WoW guides", quiet: true, board: true });
    const one = linkedCardWords({ kind: "message", message: reply("", { deleted_at: 8 }) }, holding(opening()), "linger.example");
    expect(one).toEqual({
      title: "This reply was deleted",
      where: "in “WoW dungeon guides” on WoW guides",
      label: "This reply was deleted, in “WoW dungeon guides” on WoW guides",
      quiet: true,
      board: true,
    });
  });

  it("draws the first picture in a post or a reply in the mark's place, the smaller copy where there is one", () => {
    const video = { ...picture, id: "f0", mime: "video/mp4", display_url: undefined };
    expect(linkedCardWords({ kind: "message", message: reply("The map.", { attachments: [video, picture] }) }, onBoard, "linger.example")?.picture).toBe("/objects/map-960");
    const { display_url: _smaller, ...original } = picture;
    expect(linkedCardWords({ kind: "message", message: opening({ attachments: [original] }) }, onBoard, "linger.example")?.picture).toBe("/objects/map");
    expect(linkedCardWords({ kind: "message", message: reply("Just a clip.", { attachments: [video] }) }, onBoard, "linger.example")?.picture).toBeUndefined();
  });

  it("keeps the title, the words and the picture of somebody you blocked to themselves", () => {
    const blocked: LinkedPlace = { ...onBoard, blocked: new Set(["u-sam"]) };
    const words = linkedCardWords({ kind: "message", message: opening({ attachments: [picture] }) }, blocked, "linger.example");
    expect(words).toEqual({ title: "From Sam, who you blocked", where: "in WoW guides", label: "From Sam, who you blocked, in WoW guides", quiet: true, board: true });
  });

  it("names only the board for a reply in a post started by somebody you blocked: the title is their words", () => {
    const theirs = holding(opening({ author_id: "u-jo" }));
    const words = linkedCardWords({ kind: "message", message: reply("Bring fire resistance.") }, { ...theirs, blocked: new Set(["u-jo"]) }, "linger.example");
    expect(words?.where).toBe("Sam in WoW guides");
    expect(JSON.stringify(words)).not.toContain("WoW dungeon guides");
  });

  it("leaves a message in a room as it was: no board's mark, and no picture", () => {
    const words = linkedCardWords({ kind: "message", message: said("look", { attachments: [picture] }) }, onBoard, "linger.example");
    expect(words).toEqual({ title: "look", where: "Sam in #general", label: "Sam: look, in #general", quiet: false });
  });
});
