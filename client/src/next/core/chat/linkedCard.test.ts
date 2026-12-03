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
