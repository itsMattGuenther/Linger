import { describe, expect, it, vi } from "vitest";
import type { GatewayState } from "../../../lib/gateway";
import type { Room } from "../../../generated/Room";
import type { User } from "../../../generated/User";

// The store reaches for a notifier and a sound player at load; neither matters here.
vi.mock("../../../lib/notify", () => ({ considerFrame: () => undefined }));
vi.mock("../../../lib/sound", () => ({ playKnock: () => false, playSound: () => false }));

const { serverState, typingRunsOut } = await import("../../../lib/gateway");
const { conversationIn, micsHere, openingAt, tabModel, typingIn, voiceHere } = await import("./conversation");

const HOME = "https://home.example";
const NOW = Date.parse("2026-09-25T22:52:00Z");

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

function room(id: string, name: string, extra: Partial<Room> = {}): Room {
  return { id, slug: name, name, topic: null, kind: "room", member_ids: null, position: 0, archived_at: null, last_message_id: null, ...extra };
}

const matt = person("u-matt", "Matt");
const eli = person("u-eli", "Eli");
const jules = person("u-jules", "Jules");

function evening(extra: Partial<GatewayState> = {}): GatewayState {
  return {
    ...serverState(HOME),
    me: matt,
    users: [matt, eli, jules],
    rooms: [room("r-general", "general"), room("r-old", "old", { archived_at: 1 })],
    dms: [room("d-jules", "d-jules", { kind: "dm", member_ids: ["u-matt", "u-jules"] }), room("d-both", "d-both", { kind: "dm", member_ids: ["u-matt", "u-eli", "u-jules"] })],
    presence: [
      { user_id: "u-eli", state: "in_room", room_id: "r-general", away_message: null },
      { user_id: "u-jules", state: "away", room_id: null, away_message: null },
    ],
    ...extra,
  };
}

const tab = (roomId: string) => ({ server: HOME, roomId });

describe("what the chat window shows about a conversation", () => {
  it("finds rooms and DMs you can see, and not archived rooms", () => {
    const state = evening();
    expect(conversationIn(state, "r-general")?.name).toBe("general");
    expect(conversationIn(state, "d-jules")?.kind).toBe("dm");
    expect(conversationIn(state, "r-old")).toBeNull();
    expect(conversationIn(state, "r-missing")).toBeNull();
  });

  it("names a room's tab by its name with a #, and a DM's by who's in it", () => {
    const state = evening();
    expect(tabModel(tab("r-general"), state, true, new Set())).toMatchObject({ id: `${HOME}#r-general`, title: "general", label: "#general", lead: { kind: "room" } });
    expect(tabModel(tab("d-jules"), state, true, new Set())).toMatchObject({ title: "Jules", label: "DM with Jules", lead: { kind: "person", user: jules, state: "away" } });
    // A group DM has no one person to lead with.
    expect(tabModel(tab("d-both"), state, true, new Set())?.lead).toBeNull();
    // A board is its name, with its book, and says it's a board (SPEC §4.21).
    const boards = evening({ boards: [room("b-guides", "WoW guides", { kind: "board" }), room("b-old", "Old", { kind: "board", archived_at: 1 })] });
    expect(conversationIn(boards, "b-guides")?.kind).toBe("board");
    // An archived board can still be read (SPEC §4.21): a hit or a link opens it. An archived room can't.
    expect(conversationIn(boards, "b-old")?.archived_at).toBe(1);
    expect(conversationIn(evening({ rooms: [room("r-attic", "attic", { archived_at: 1 })] }), "r-attic")).toBeNull();
    expect(tabModel(tab("b-guides"), boards, true, new Set())).toMatchObject({ title: "WoW guides", label: "WoW guides, a board", lead: { kind: "board" } });
    expect(tabModel(tab("r-missing"), state, true, new Set())).toBeNull();
  });

  it("names a room named with its own # with one, beside its # mark and in words (#1008)", () => {
    const music = evening({ rooms: [room("r-music", "#music")] });
    expect(tabModel(tab("r-music"), music, true, new Set())).toMatchObject({ title: "music", label: "#music", lead: { kind: "room" } });
  });

  it("is bold only for something new in a tab that isn't showing", () => {
    const state = evening({ newest: { "r-general": "m2" }, read: { "r-general": "m1" } });
    expect(tabModel(tab("r-general"), state, false, new Set())?.fresh).toBe(true);
    expect(tabModel(tab("r-general"), state, true, new Set())?.fresh).toBe(false);
    expect(tabModel(tab("r-general"), { ...state, read: { "r-general": "m2" } }, false, new Set())?.fresh).toBe(false);
  });

  it("lights a DM's tab with something new while another shows, never a room's (#291)", () => {
    const state = evening({ newest: { "r-general": "m2", "d-jules": "m4" }, read: { "r-general": "m1", "d-jules": "m3" } });
    expect(tabModel(tab("d-jules"), state, false, new Set())).toMatchObject({ fresh: true, lit: true });
    // Showing, it's being read: neither.
    expect(tabModel(tab("d-jules"), state, true, new Set())).toMatchObject({ fresh: false, lit: false });
    // A room with something new is bold only.
    expect(tabModel(tab("r-general"), state, false, new Set())).toMatchObject({ fresh: true, lit: false });
    // Read, it goes out.
    expect(tabModel(tab("d-jules"), { ...state, read: { ...state.read, "d-jules": "m4" } }, false, new Set())?.lit).toBe(false);
  });

  it("says whose voice is in a room, and lights it when someone there is talking", () => {
    const voice = { "r-general": [{ session_id: "s-eli", user_id: "u-eli" }] };
    const state = evening({ voice });
    expect(tabModel(tab("r-general"), state, true, new Set())).toMatchObject({ voice: "others", speaking: false });
    expect(tabModel(tab("r-general"), state, true, new Set(["u-eli"]))?.speaking).toBe(true);
    expect(tabModel(tab("d-jules"), state, true, new Set(["u-eli"]))).toMatchObject({ voice: null, speaking: false });
    const mine = evening({ voice, myVoice: { ...({} as NonNullable<GatewayState["myVoice"]>), roomId: "r-general" } });
    expect(tabModel(tab("r-general"), mine, true, new Set())?.voice).toBe("mine");
    expect(voiceHere(state, "r-general")).toEqual(["u-eli"]);
    expect(voiceHere(state, "d-jules")).toEqual([]);
  });

  it("names somebody in voice once, however many seats they hold (#451)", () => {
    const voice = {
      "r-general": [
        { session_id: "s-1", user_id: "u-eli" },
        { session_id: "s-2", user_id: "u-matt" },
        { session_id: "s-3", user_id: "u-eli" },
        { session_id: "s-4", user_id: "u-matt" },
      ],
    };
    expect(voiceHere(evening({ voice }), "r-general")).toEqual(["u-eli", "u-matt"]);
  });

  it("knows whose microphone is off in a conversation, yours from your own controls", () => {
    const voice = {
      "r-general": [
        { session_id: "s-eli", user_id: "u-eli", controls: { muted: true, deafened: false } },
        { session_id: "s-jules", user_id: "u-jules", controls: { muted: true, deafened: true } },
        { session_id: "s-matt", user_id: "u-matt", controls: { muted: false, deafened: false } },
      ],
    };
    const seat = { ...({} as NonNullable<GatewayState["myVoice"]>), roomId: "r-general", muted: true, deafened: false };
    const state = evening({ voice, myVoice: seat });
    expect(Object.fromEntries(micsHere(state, "r-general"))).toEqual({ "u-eli": "muted", "u-jules": "deafened", "u-matt": "muted" });
    // Back on: gone from the list, whatever the server last heard.
    const on = evening({ voice: { "r-general": [{ session_id: "s-matt", user_id: "u-matt", controls: { muted: true, deafened: false } }] }, myVoice: { ...seat, muted: false } });
    expect(Object.fromEntries(micsHere(on, "r-general"))).toEqual({});
    // Push-to-talk with the key up closes the microphone but isn't a mute (#232).
    const keyUp = evening({ voice: { "r-general": [] }, myVoice: { ...seat, muted: false, pushToTalk: true, talkHeld: false } });
    expect(Object.fromEntries(micsHere(keyUp, "r-general"))).toEqual({});
    expect(Object.fromEntries(micsHere(state, "d-jules"))).toEqual({});
  });

  it("lists who's typing, without you, and forgets anyone gone quiet", () => {
    const state = evening({ typing: { "r-general": { "u-eli": NOW - 1_000, "u-jules": NOW - 60_000 } } });
    expect(typingIn(state, "r-general", NOW)).toEqual([eli]);
    expect(typingIn(state, "d-jules", NOW)).toEqual([]);
  });

  it("says when the typing line next changes by itself, and never while nobody types (#511)", () => {
    const state = evening({ typing: { "r-general": { "u-eli": NOW - 1_000, "u-dave": NOW - 3_000, "u-jules": NOW - 60_000, "u-matt": NOW - 5_500 } } });
    // Dave runs out first, six seconds after he said so; Jules has already, and you never count.
    expect(typingRunsOut(state, "r-general", NOW)).toBe(NOW + 3_000);
    expect(typingIn(state, "r-general", NOW + 3_000)).toEqual([eli]);
    expect(typingRunsOut(state, "r-general", NOW + 3_000)).toBe(NOW + 5_000);
    expect(typingRunsOut(state, "r-general", NOW + 5_000)).toBeNull();
    expect(typingRunsOut(state, "d-jules", NOW)).toBeNull();
  });

  it("opens on where you left off only when something arrived since", () => {
    const state = evening({ newest: { "r-general": "m9", "d-jules": "m5" }, read: { "r-general": "m4", "d-jules": "m5" } });
    expect(openingAt(state, "r-general")).toBe("m4");
    expect(openingAt(state, "d-jules")).toBeNull();
    // Never read: nothing to come back to, so the newest.
    expect(openingAt(state, "d-both")).toBeNull();
    // Your DM with yourself, however far behind this device is (#1129).
    const behind = { ...state, newest: { ...state.newest, "d-jules": "m9" } };
    expect(openingAt(behind, "d-jules")).toBe("m5");
    const own = behind.dms.map((dm) => (dm.id === "d-jules" ? { ...dm, yourself: true } : dm));
    expect(openingAt({ ...behind, dms: own }, "d-jules")).toBeNull();
  });
});
