/**
 * The buddy list window, drawn from the prototype's Friday evening
 * (`next/evening.ts`) with no server and no desktop shell. What the list
 * shows is the list model's job and is unit-tested; this page is for
 * looking at it and for `tests/browser/next-list.spec.ts` to measure.
 *
 * Open it with `pnpm exec vite` at /tests/fixtures/next-list.html. The
 * window is the list's real size: 340 wide by 820 tall.
 *
 * `?servers`: the prototype's three servers (next/servers.ts), all folded
 * as the app starts them (#712); `&first` opens the first and leaves the
 * others folded, `&open` opens them all, `&quiet` makes Ashen Lanterns quiet, `&awayfail` has Casa da
 * Ribeira refuse to save an away message. `&many` and `&raid` go to The Good
 * Company: fifteen rooms, and raid night.
 *
 * `?away`: you're away; `&back` has you back at the computer, still away
 * (#392).
 *
 * `?fields`: Jules and you have fields with labels of your own and web
 * addresses in them (#270); `&long` makes them as long as the server takes.
 *
 * `?raid`: raid night (#197), forty-five more people in #general and its
 * voice (next/raid.ts); with `?voice`, you're in it too, 48 in all, and
 * `window.talk(ids)` says who is talking now. `&oneline`: one line per
 * person, as Settings → Appearance can set (#197).
 */
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ApiError } from "../../src/lib/api";
import { apply, serverState } from "../../src/lib/gateway";
import type { GatewayState } from "../../src/lib/gateway";
import { knockOn } from "../../src/next/core/knock";
import { withAway, withLine } from "../../src/next/core/you";
import { listModel } from "../../src/next/core/list";
import { moveServer, seatsWords, serverHeader } from "../../src/next/core/servers";
import type { ServerListing } from "../../src/next/app/list/ListView";
import { voiceModel } from "../../src/next/core/voice";
import { startingBank } from "../../src/next/core/you";
import { ListView } from "../../src/next/app/list/ListView";
import "../../src/next/styles/app.css";
import type { User } from "../../src/generated/User";
import type { VoicePeer } from "../../src/generated/VoicePeer";
import { NOW, SERVER, SERVER_NAME, dms, evening, ownFields, people, withFields } from "./next/evening";
import { GUILD, LISBON, guild, lisbon, serverInfo } from "./next/servers";
import { raid } from "./next/raid";

// `?voice`: you're in voice in #general, Eli talking. `&ptt`: with push-to-talk,
// the key up. `&mics`: Jules deafened and out of reach, Eli on a client that
// doesn't share its microphone (VOICE-6, VOICE-7). `&muted`, `&deafened`: your
// own controls pressed (deafening mutes too, as `setVoiceDeafened` does).
const query = new URLSearchParams(location.search);
// `?holdknock`: a knock waits until the test answers it with
// `window.answerKnock(true)` (it went through) or `(false)` (it didn't).
const heldKnocks: ((ok: boolean) => void)[] = [];
declare global {
  interface Window {
    answerKnock?: (ok: boolean) => void;
    talk?: (ids: string[]) => void;
    /** `?servers`: your status on server `id` changed somewhere else (Settings, another device). */
    statusElsewhere?: (id: string, line: string | null) => void;
  }
}
// `&oneline`: one line per person (#197), saved before the list reads it;
// without it, two lines, whatever an earlier page saved.
window.localStorage.setItem("linger.next.peopleOneLine", String(query.has("oneline")));
window.answerKnock = (ok) => heldKnocks.shift()?.(ok);
// `?away`: you're away already, so the top card offers "I'm back", and the
// server says so to everyone, as it does once an away message is saved.
const evenings = query.has("raid") ? raid(evening(serverState(SERVER))) : evening(serverState(SERVER));
// `?wide`: your name is long for the top card and in a wide pixel face, bold
// (#1018); `?wide=all`, as long as a name may be.
const WIDE = query.get("wide");
const night =
  WIDE === null
    ? evenings
    : (() => {
        const display_name = WIDE === "all" ? "Maximiliana Wolfenstein-Hargrove" : "Rosalind Marsh";
        const widen = (user: User): User => ({ ...user, display_name, style: { ...user.style, font_key: "silkscreen", weight: 700 } });
        return { ...evenings, me: evenings.me && widen(evenings.me), users: evenings.users.map((user) => (user.id === evenings.me?.id ? widen(user) : user)) };
      })();
const base = query.has("away")
  ? (() => {
      const away = "walking the dog 🐕";
      const me = night.me && { ...night.me, status: night.me.status && { ...night.me.status, away_message: away } };
      return {
        ...night,
        me,
        users: night.users.map((user) => (me && user.id === me.id ? me : user)),
        presence: night.presence.map((entry) => (me && entry.user_id === me.id ? { ...entry, state: "away" as const, room_id: null, away_message: away } : entry)),
      };
    })()
  : night;
// `?screen=shared`: Jules shares their screen in #general's voice (#360), and
// Eli watches it; `=watching`, you watch it too. `?screen=sharing`: you
// share, Eli and Jules watching.
const SCREEN = query.get("screen");
const screenOf = (peer: VoicePeer): VoicePeer => {
  if (SCREEN === "shared" || SCREEN === "watching") {
    if (peer.user_id === people.jules.id) return { ...peer, screen: { fps: 30 as const } };
    if (peer.user_id === people.eli.id) return { ...peer, watching: "s-jules" };
    if (SCREEN === "watching" && peer.user_id === people.matt.id) return { ...peer, watching: "s-jules" };
  }
  if (SCREEN === "sharing") {
    if (peer.user_id === people.matt.id) return { ...peer, screen: { fps: 60 as const } };
    return { ...peer, watching: "s-matt" };
  }
  return peer;
};
const state: GatewayState = query.has("voice")
  ? {
      ...base,
      sessionId: "s-matt",
      voice: {
        "r-general": [
          ...(base.voice["r-general"] ?? []).map((peer) =>
            query.has("mics") ? { session_id: peer.session_id, user_id: peer.user_id, controls: peer.user_id === people.jules.id ? { muted: true, deafened: true } : undefined } : peer,
          ),
          { session_id: "s-matt", user_id: people.matt.id },
        ].map(screenOf),
      },
      myVoice: {
        roomId: "r-general",
        muted: query.has("muted") || query.has("deafened"),
        deafened: query.has("deafened"),
        mutedBeforeDeafen: false,
        pushToTalk: query.has("ptt"),
        talkHeld: false,
        moved: false,
        audio: "sending",
        // `?refused`: the microphone picked in Settings wouldn't open (#398).
        refused: query.has("refused") ? { name: "Headset Microphone (SteelSeries Arctis Nova 5)", why: "the device is in use" } : null,
        peers: query.has("mics") ? { "s-jules": "failed" } : {},
        speaking: { "s-eli": true },
        talking: false,
        volumes: {},
      },
    }
  : base;
// `?crowd`: four more people, so the new-message picker can reach its limit of seven.
const crowd = ["Ada", "Bo", "Kit", "Noor"].map((name) => ({
  ...people.callie,
  id: `u-${name.toLowerCase()}`,
  username: name.toLowerCase(),
  display_name: name,
  status: null,
}));
const crowded = query.has("crowd") ? { ...state, users: [...state.users, ...crowd] } : state;
// `?nodms`: nobody has started a DM yet.
const noDms = query.has("nodms") ? { ...crowded, dms: [] } : crowded;
// `?bare`: a brand-new server: no rooms, no DMs, nobody else, and you're the
// host (`&member` for somebody who isn't). `?many`: fifteen rooms, three of
// them busy (decision 22).
const hostMe = (me: typeof noDms.me) => (me ? { ...me, is_host: !query.has("member") } : me);
const bare = query.has("bare")
  ? { ...noDms, rooms: [], dms: [], me: hostMe(noDms.me), users: noDms.users.filter((user) => user.id === noDms.me?.id).map((user) => ({ ...user, is_host: !query.has("member") })), presence: noDms.presence.filter((entry) => entry.user_id === noDms.me?.id) }
  : noDms;
// `?talked`: DMs with Dave and with Jen (offline) too, both read, Dave's
// spoken in before Jules's (#351): the people you're talking to come first
// in their group, and one who writes shows even in a folded group.
const talked = query.has("talked")
  ? {
      ...bare,
      dms: [
        ...bare.dms,
        { ...dms.jules, id: "d-dave", slug: "d-dave", member_ids: [people.matt.id, people.dave.id], last_message_id: "m000026" },
        { ...dms.jules, id: "d-jen", slug: "d-jen", member_ids: [people.matt.id, people.jen.id], last_message_id: "m000025" },
      ],
      newest: { ...bare.newest, "d-dave": "m000026", "d-jen": "m000025" },
      read: { ...bare.read, "d-dave": "m000026", "d-jen": "m000025" },
    }
  : bare;
const many = query.has("many")
  ? {
      ...talked,
      rooms: [
        ...talked.rooms,
        ...Array.from({ length: 15 - talked.rooms.length }, (_, n) => ({ ...(talked.rooms[0] ?? ({} as never)), id: `r-extra-${n}`, slug: `extra-${n}`, name: `quiet-room-${n + 1}`, position: 10 + n, last_message_id: null })),
      ],
    }
  : talked;
// `?idle`: Callie hasn't touched anything for ten minutes (#259).
// `?idle=many`: Callie, Eli and Dave are all idle, as a busy evening's list
// looks. Callie's and Eli's names glow, and they have no status line, so
// their rows are a name and nothing under it.
const idleIds = query.get("idle") === "many" ? new Set([people.callie.id, people.eli.id, people.dave.id]) : new Set([people.callie.id]);
const glowing = new Set(query.get("idle") === "many" ? [people.callie.id, people.eli.id] : []);
const glowUp = (user: User): User =>
  glowing.has(user.id) ? { ...user, style: { ...user.style, effect: "glow" }, status: user.status && { ...user.status, line: null } } : user;
const shown = query.has("idle")
  ? {
      ...many,
      users: many.users.map(glowUp),
      presence: many.presence.map((entry) => (idleIds.has(entry.user_id) ? { ...entry, state: "idle" as const, room_id: null } : entry)),
    }
  : many;
// `?fields`: Jules and you have fields with labels of your own, web
// addresses among them (#270); `&long`, as long as the server takes.
const fielded = query.has("fields")
  ? (() => {
      const fields = ownFields(query.has("long"));
      const wearing = (user: User): User => (user.id === people.jules.id || user.id === people.matt.id ? withFields(user, fields) : user);
      return { ...shown, me: shown.me && wearing(shown.me), users: shown.users.map(wearing) };
    })()
  : shown;
// `?longstatus`: Dave's status runs longer than his row (#351): hovering
// his row shows it whole.
const described = query.has("longstatus")
  ? {
      ...fielded,
      users: fielded.users.map((user) =>
        user.id === people.dave.id && user.status
          ? { ...user, status: { ...user.status, line: "side two, then side one again, then probably side two, so nobody talk to me until eleven" } }
          : user,
      ),
    }
  : fielded;
// `?clock`: Jules shows her local time, in Tokyo, and so do you, in
// Chicago (#604).
const clocked = query.has("clock")
  ? (() => {
      const zones: Record<string, string> = { [people.jules.id]: "Asia/Tokyo", [people.matt.id]: "America/Chicago" };
      const zoned = (user: User): User => (zones[user.id] === undefined ? user : { ...user, time_zone: zones[user.id] });
      return { ...described, me: described.me && zoned(described.me), users: described.users.map(zoned) };
    })()
  : described;
const speaking = new Set([people.eli.id]);
const voice = voiceModel(state, speaking);
const opened: string[] = [];
// The page records what was opened, for the spec to read back.
const note = (what: string) => {
  opened.push(what);
  document.body.dataset.opened = opened.join(",");
};

const root = document.getElementById("root");
if (!root) throw new Error("missing #root");

/**
 * `?live`: the spec says things in conversations through `window.linger`, and
 * the real store folds them in. `said` is a message arriving (anyone's, yours
 * included); `read` is its window reading up to the newest, as the chat window
 * does for a message you just sent.
 */
interface Live {
  said: (roomId: string, authorId: string) => void;
  read: (roomId: string) => void;
}

/** A screen to share in the test page (#360): a slide that ticks, played as a stream. */
/** The fake screen as your share's preview. */
function previewOf(stream: MediaStream | null): { kind: "stream"; stream: MediaStream } | null {
  return stream ? { kind: "stream", stream } : null;
}

let fakeScreenStream: MediaStream | null = null;
function fakeScreen(): MediaStream | null {
  if (fakeScreenStream) return fakeScreenStream;
  const canvas = document.createElement("canvas");
  canvas.width = 640;
  canvas.height = 360;
  const context = canvas.getContext("2d");
  if (!context || typeof canvas.captureStream !== "function") return null;
  const paint = () => {
    context.fillStyle = "#f6f3ec";
    context.fillRect(0, 0, 640, 360);
    context.fillStyle = "#2f6f62";
    context.fillRect(0, 0, 20, 360);
    context.fillStyle = "#1c2733";
    context.font = "bold 44px sans-serif";
    context.fillText("The river loop", 60, 120);
    context.font = "24px sans-serif";
    context.fillText("Meet at the mill car park", 60, 190);
    context.fillText("6.5 km, mostly flat", 60, 230);
    requestAnimationFrame(paint);
  };
  paint();
  fakeScreenStream = canvas.captureStream(30);
  return fakeScreenStream;
}

/** One server, as the list has always been. */
function OneServer() {
  const [held, setHeld] = useState<GatewayState>(clocked);
  // `?raid`: who's talking changes when the spec says so.
  const [talkers, setTalkers] = useState<ReadonlySet<string>>(speaking);
  useEffect(() => {
    if (!query.has("raid")) return;
    window.talk = (ids) => setTalkers(new Set(ids));
    document.body.dataset.raid = "ready";
  }, []);
  const voiceNow = query.has("raid") ? voiceModel(state, talkers) : voice;
  useEffect(() => {
    if (!query.has("live")) return;
    let next = 100;
    const live: Live = {
      said: (roomId, authorId) => {
        const id = `m${String((next += 1)).padStart(6, "0")}`;
        setHeld((now) =>
          apply(now, {
            s: 0,
            op: "message.create",
            d: { id, room_id: roomId, author_id: authorId, body: "hi", reply_to: null, attachments: [], reactions: [], pinned_at: null, edited_at: null, deleted_at: null, created_at: NOW },
          }),
        );
      },
      read: (roomId) => setHeld((now) => ({ ...now, read: { ...now.read, [roomId]: now.newest[roomId] ?? "" } })),
    };
    (window as unknown as { linger: Live }).linger = live;
    document.body.dataset.live = "ready";
  }, []);
  const listing: ServerListing = {
    id: SERVER,
    name: SERVER_NAME,
    accent: "amber",
    model: listModel(held, NOW),
    header: serverHeader(held, listModel(held, NOW), false),
    quiet: false,
    speaking: talkers,
    onOpenRoom: (id) => note(`room:${id}`),
    onOpenDm: (id) => note(`dm:${id}`),
    onOpenPerson: (user, dm) => note(`person:${user.id}:${dm ?? "new"}`),
    onMessage: (user) => note(`message:${user.id}`),
    onStartDm: async (people) => {
      note(`newdm:${people.map((person) => person.id).join(",")}`);
      // `?dmfail`: the server refuses, and the picker says so and stays open.
      return query.has("dmfail") ? "The server didn't answer." : null;
    },
    onHost: (section) => note(`host:${section}`),
    onKnock: async (user) => {
      note(`knock:${user.id}`);
      // `?limit`: the fourth knock inside an hour (SPEC §4.9), refused the
      // way the server refuses it, with 19 minutes 10 seconds to go.
      return knockOn({
        knock: async () => {
          if (query.has("limit")) throw new ApiError(429, { code: "RATE_LIMITED", message: "Slow down a little.", retry_after_ms: 1_150_000 });
          if (query.has("holdknock")) {
            await new Promise<void>((settle, fail) => heldKnocks.push((ok) => (ok ? settle() : fail(new Error("the server didn't answer")))));
          }
        },
      }, user.id);
    },
  };
  return (
    <ListView
      servers={[listing]}
      voice={
        voiceNow
          ? {
              ...voiceNow,
              onGoToRoom: () => note(`go:${voiceNow.roomId}`),
              onMute: (muted) => note(`mute:${muted}`),
              onDeafen: (deafened) => note(`deafen:${deafened}`),
              onLeave: () => note("leave"),
              // `?screen`: Share beside your controls (#360); `=sharing` your share, its
              // small copy a canvas that changes, so the box can be seen working.
              ...(SCREEN !== null
                ? {
                    share: {
                      sharing: SCREEN === "sharing",
                      unavailable: SCREEN === "full" ? "Three people are sharing here already." : undefined,
                      onShare: (quality: string) => note(`share:${quality}`),
                      onStop: () => note("stop sharing"),
                      // `&sound`: the computer's sound goes with it (#736), or `=failed` couldn't.
                      box:
                        SCREEN === "sharing"
                          ? {
                              preview: previewOf(fakeScreen()),
                              watching: "Eli and Jules are watching",
                              starting: false,
                              wentBlack: query.has("black"),
                              ...(query.has("sound") ? { sound: query.get("sound") === "failed" ? ("failed" as const) : ("on" as const) } : {}),
                            }
                          : null,
                      // `=stopped`: your last share didn't start, and the bar says why.
                      stopped: SCREEN === "stopped" ? "Three people are sharing here already, so yours didn't start." : null,
                    },
                    // `=shared`: Jules's share, and Watch (#746); `=watching` you watch it.
                    ...(SCREEN === "shared" || SCREEN === "watching"
                      ? { watch: { sharers: [{ session: "s-jules", user: people.jules, watching: SCREEN === "watching" }], onWatch: (session: string) => note(`watch:${session}`) } }
                      : {}),
                  }
                : {}),
              // `?raid`: chips and the everyone card open volumes (#197).
              ...(query.has("takeout") || query.has("raid")
                ? { onVolume: (person: { user: { id: string } }, volume: number) => note(`volume:${person.user.id}:${volume}`) }
                : {}),
              // `?takeout`: you're the host, so a chip's card can take them
              // out of voice (#423); `&takeoutfail` has the server refuse.
              ...(query.has("takeout")
                ? {
                    onTakeOut: async (person: { user: { id: string } }) => {
                      note(`takeout:${voiceNow.roomId}:${person.user.id}`);
                      return query.has("takeoutfail") ? "They aren't in voice there." : null;
                    },
                  }
                : {}),
            }
          : undefined
      }
      onEditProfile={() => note("settings:profile")}
      nudge={query.has("back") ? { onDismiss: () => note("stay away") } : undefined}
      you={{
        awayChoices: () => startingBank([]),
        forgetAway: (message) => note(`forget:${message}`),
        saveLine: async (line) => {
          note(`line:${line}`);
          return null;
        },
        goAway: async (message) => {
          note(`away:${message}`);
          return null;
        },
        comeBack: async () => {
          note("back");
          return null;
        },
      }}
    />
  );
}

/** Your status on one server changed, as the store folds in the saved you. */
function withStatus(held: GatewayState, status: NonNullable<GatewayState["me"]>["status"]): GatewayState {
  const me = held.me && { ...held.me, status };
  return { ...held, me, users: held.users.map((user) => (me && user.id === me.id ? me : user)) };
}

const NAMES: Record<string, { name: string; accent: string }> = {
  [SERVER]: { name: SERVER_NAME, accent: "amber" },
  ...serverInfo,
};

/** The prototype's three servers, each with its own you, in an order you can change. */
function Servers() {
  const [states, setStates] = useState<Record<string, GatewayState>>(() => ({
    // `many` is `state` with what the page's other options add: `&many`'s rooms, say.
    [SERVER]: many,
    [GUILD]: guild(serverState(GUILD)),
    // `&waiting`: Casa da Ribeira hasn't said who you are yet.
    [LISBON]: query.has("waiting") ? serverState(LISBON) : lisbon(serverState(LISBON)),
  }));
  const [order, setOrder] = useState<string[]>([SERVER, GUILD, LISBON]);
  const [quiet, setQuiet] = useState<ReadonlySet<string>>(() => new Set(query.has("quiet") ? [GUILD] : []));
  const restatus = (id: string, change: (held: GatewayState) => NonNullable<GatewayState["me"]>["status"]) =>
    setStates((all) => {
      const held = all[id];
      return held ? { ...all, [id]: withStatus(held, change(held)) } : all;
    });

  window.statusElsewhere = (id, line) => restatus(id, (held) => withLine(held.me?.status, line ?? ""));
  const listings = order.flatMap((id): ServerListing[] => {
    const held = states[id];
    const info = NAMES[id];
    if (!held || !info) return [];
    const model = listModel(held, NOW);
    return [
      {
        id,
        name: info.name,
        accent: info.accent,
        model,
        header: serverHeader(held, model, quiet.has(id)),
        quiet: quiet.has(id),
        speaking: id === SERVER ? speaking : undefined,
        onOpenRoom: (room) => note(`room:${id}:${room}`),
        onOpenDm: (dm) => note(`dm:${id}:${dm}`),
        onOpenPerson: (user, dm) => note(`person:${id}:${user.id}:${dm ?? "new"}`),
        onMessage: (user) => note(`message:${id}:${user.id}`),
        onKnock: async (user) => {
          note(`knock:${id}:${user.id}`);
          return { ok: true };
        },
        onStartDm: async (chosen) => {
          note(`newdm:${id}:${chosen.map((person) => person.id).join(",")}`);
          return null;
        },
        saveLine: async (line) => {
          note(`line:${id}:${line}`);
          restatus(id, (held) => withLine(held.me?.status, line));
          return null;
        },
      },
    ];
  });

  const inVoice = voice && states[SERVER]?.myVoice;
  const voiceCount = voice ? voice.people.length : 0;
  return (
    <ListView
      servers={listings}
      folded={query.has("first") ? order.slice(1) : query.has("open") ? [] : undefined}
      onQuiet={(id, on) => {
        note(`quiet:${id}:${on}`);
        setQuiet((held) => {
          const next = new Set(held);
          if (on) next.add(id);
          else next.delete(id);
          return next;
        });
      }}
      onMove={(id, by) => {
        note(`move:${id}:${by}`);
        setOrder((held) => moveServer(held, id, by));
      }}
      onProfileOn={(id) => note(`profile:${id}`)}
      everywhere={{
        awayChoices: () => startingBank([]),
        forgetAway: (message) => note(`forget:${message}`),
        goAway: async (message, chosen) => {
          note(`away:${chosen.join("+")}:${message}`);
          const answers: Record<string, string | null> = {};
          for (const id of chosen) {
            if (query.has("awayfail") && id === LISBON) {
              answers[id] = "Casa da Ribeira didn't answer. Try again in a moment.";
              continue;
            }
            answers[id] = null;
            restatus(id, (held) => withAway(held.me?.status, message));
          }
          return answers;
        },
        comeBack: async (chosen) => {
          note(`back:${chosen.join("+")}`);
          for (const id of chosen) restatus(id, (held) => withAway(held.me?.status, null));
          return Object.fromEntries(chosen.map((id) => [id, null]));
        },
      }}
      voice={
        voice && inVoice
          ? {
              ...voice,
              server: { name: SERVER_NAME, accent: "amber", seats: seatsWords(voiceCount) },
              onGoToRoom: () => note(`go:${voice.roomId}`),
              onMute: (muted) => note(`mute:${muted}`),
              onDeafen: (deafened) => note(`deafen:${deafened}`),
              onLeave: () => note("leave"),
            }
          : undefined
      }
    />
  );
}

createRoot(root).render(<StrictMode>{query.has("servers") ? <Servers /> : <OneServer />}</StrictMode>);
