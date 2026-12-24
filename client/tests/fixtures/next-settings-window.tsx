/**
 * The real Settings window (`src/next/app/settings/SettingsWindow.tsx`),
 * wired end to end with the desktop shell, the list window and the server
 * faked in the page (`next/desktop.ts`), for
 * `tests/browser/next-settings-window.spec.ts`: saving through the borrowed
 * sign-in, and asking the list window for what only it may do.
 *
 * Open it at /tests/fixtures/next-settings-window.html. Options:
 * `?section=invites` opens on a section; `?member` is you as a member, not
 * the host; `?cohost` is you as a co-host, with Eli the host (#424); `?refuse` has the list window refuse a rule or a password;
 * `?servers` signs in to the guild and Lisbon too, so Servers shows, and the
 * server picker above the sections (#719); `&server=` (an address) opens on
 * that one, as the shell's `next_open_settings` does. `?waiting` has the
 * list window still trying a saved server it hasn't reached (#1040), and
 * `window.shell.waiting(servers)` is it saying that list changed.
 * Starting at sign-in (#228) is off on this computer; `?autostart=on` has it
 * on already, `?autostart=refuse` has the computer refuse to change it,
 * `?autostart=ignores` has it take the change without keeping it,
 * `?autostart=none` is a computer where it isn't offered, and
 * `?autostart=hyprland` is a desktop that won't start it by itself.
 * `?macinput` is a Mac where macOS hasn't allowed the talk key under Input
 * Monitoring yet (#1061), and `window.shell.allowTalkKey(on)` is the person
 * turning it on or off in System Settings; `?macinput=on` starts allowed.
 * Without it the shell says nothing about the talk key's reach.
 * A theme saved as a file is on `body[data-themefile]`; `?nosave` has the
 * computer refuse it, and `?slowsave` take until a `themesaved` event on the
 * window (#1106). What the other windows are told of a theme being made
 * (#1107) is on `body[data-trying]`: its window color, or `none`.
 * The server runs 0.4.4 and so does the newest release; `?serverVersion=0.4.3`
 * has the server answer an older one (#314).
 * `window.shell.prefs(prefs)` is the list window saying your servers'
 * order or Quiet changed.
 * Report and block (T-1605): `?blocked` has you blocking Jules, for Account's
 * list; `?reports` has one report open for you, the host, from Eli about a
 * message of Jules's in #general, for People. Unblocking, deleting the message
 * and closing the report are written down, and the list window passes on
 * what changed, as the real one does.
 * Where you're signed in (#1085): this Windows computer and four more, and
 * signing one out is written down; `?oldserver` is a server from before it
 * could say, `?lost` has the server not answer.
 * A code that adds another device (#1086) is the spec's to move along
 * (`next/deviceLinks.ts`), and the list window is asked to let one in;
 * `?refuse` has it refuse that too.
 * A display name that is somebody else's here in other capitals is refused
 * the way the server refuses a look-alike (#574).
 * What the window asked for is written to `body[data-did]`, `|`-separated.
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { listen } from "@tauri-apps/api/event";
import type { Invite } from "../../src/generated/Invite";
import type { NotifyRule } from "../../src/generated/NotifyRule";
import type { Report } from "../../src/generated/Report";
import type { ServerInfo } from "../../src/generated/ServerInfo";
import { serverState } from "../../src/lib/gateway";
import { SettingsWindow } from "../../src/next/app/settings/SettingsWindow";
import type { UpdateSaid } from "../../src/next/core/updates";
import "../../src/next/styles/app.css";
import { fakeDesktop, json } from "./next/desktop";
import { NOW, SERVER, SERVER_NAME, evening, messages, people } from "./next/evening";
import { GUILD, guild, LISBON, lisbon, serverInfo } from "./next/servers";
import { fakeDeviceLinks } from "./next/deviceLinks";
import { signInsOn } from "./next/signIns";

const query = new URLSearchParams(location.search);
/** A saved server that has shut down, which the list window keeps trying (#1040). */
const GONE = "https://linger.gone.example";
const night = evening(serverState(SERVER));
// `?cohost`: Eli hosts, and you're a co-host (#424).
const cohost = query.has("cohost");
const me = { ...people.matt, is_host: !query.has("member") && !cohost, is_cohost: cohost };
let info: ServerInfo = { name: SERVER_NAME, accent_key: "amber", icon_key: null, member_count: 7, created_at: NOW - 90 * 86_400_000 } as ServerInfo;
const invites: Invite[] = [];
let signIns = signInsOn("windows", Date.now());
let blocked: string[] = query.has("blocked") ? [people.jules.id] : [];
const reported = (messages["r-general"] ?? []).find((message) => message.author_id === people.jules.id);
let reports: Report[] | null = !me.is_host && !me.is_cohost
  ? null
  : query.has("reports") && reported
    ? [
        {
          id: "r-1",
          reporter_id: people.eli.id,
          user_id: people.jules.id,
          message: { id: reported.id, room_id: "r-general", excerpt: reported.body, created_at: reported.created_at },
          note: "This felt a bit much tonight.",
          created_at: NOW - 20 * 60_000,
        },
      ]
    : [];
/** The list window passes on what it holds that changed, as it does when a frame changes it. */
const shareSafety = () => window.setTimeout(() => desktop.deliver("next:shared", { v: 1, server: SERVER, shared: { myVoice: null, read: night.read, readLoaded: true, notifyRules: rules, blocked, reports } }), 10);
let rules: NotifyRule[] = [];
// What the computer has for starting at sign-in: the only record there is.
const startup = query.get("autostart");
let startsAtSignIn = startup === "on";
let macAllows = query.get("macinput") === "on";
let macRefused = false;

/**
 * The shell's microphone test stops listening: what it heard, then "done"
 * once it has played. `busy`: the microphone picked wouldn't open, and what
 * it heard nothing from was the default standing in.
 */
const micTestOver = (how: string) => {
  desktop.deliver("mictest:heard", how === "busy" ? { heard: "nothing", stood_in: true } : { heard: how, stood_in: false });
  const heard = how === "busy" ? "nothing" : how;
  window.setTimeout(() => desktop.deliver("mictest:done", null), heard === "nothing" ? 10 : query.has("long") ? 2500 : 400);
};

/** A code that adds another device (#1086): the fake server's, at every address here. */
const deviceLinks = fakeDeviceLinks({ note: (what) => desktop.note(what), serverName: SERVER_NAME, outdated: query.has("oldserver") });
const letIn = (asked: Record<string, unknown>) => {
  desktop.note(`let-in:${String(asked.server)}:${String(asked.code)}:${String(asked.allow)}`);
  if (query.has("refuse")) return { problem: "Couldn't reach the server." };
  deviceLinks.answer(asked.allow === true);
  return { problem: null };
};

const desktop = fakeDesktop({
  label: "settings",
  query,
  others: query.has("servers") ? { [GUILD]: guild(serverState(GUILD)), [LISBON]: lisbon(serverState(LISBON)) } : {},
  waiting: query.has("waiting") ? [GONE] : [],
  infos: query.has("servers") ? serverInfo : {},
  ownerState: { ...night, me, users: night.users.map((user) => (user.id === me.id ? me : cohost && user.id === people.eli.id ? { ...user, is_host: true } : user)), blocked, reports },
  // `?pressed`: an update was pressed for before this window opened, and waits
  // for you to leave voice (#1097). The list says so once, when it's asked.
  slowToListen: query.has("pressed") ? ["next:update-said"] : [],
  intents: {
    updatestep: () => {
      if (query.has("pressed")) desktop.deliver("next:update-said", { v: 1, step: { kind: "waiting", why: "voice" }, problem: null });
    },
  },
  asks: {
    "next:notify": (asked) => {
      if (query.has("refuse")) return { problem: "The server is busy." };
      // Saved: the owner tells every window the new rules, as the real one does.
      const rule = asked.rule as NotifyRule;
      rules = asked.on ? [...rules, rule] : rules.filter((held) => held.target_user_id !== rule.target_user_id || held.room_id !== rule.room_id);
      window.setTimeout(() => desktop.deliver("next:shared", { v: 1, server: SERVER, shared: { myVoice: null, read: night.read, readLoaded: true, notifyRules: rules } }), 10);
      return { problem: null };
    },
    "next:letin": letIn,
    "next:password": (asked) => ({ problem: asked.current === "old-secret" ? null : "That isn't your current password." }),
  },
  commands: {
    "plugin:webview|set_webview_zoom": (args) => desktop.note(`zoom:${String(args.value)}`),
    "plugin:window|scale_factor": () => 1,
    "plugin:window|inner_size": () => ({ width: 720, height: 640 }),
    "plugin:window|set_size": (args) => desktop.note(`size:${JSON.stringify(args.value)}`),
    app_version: () => "0.3.6",
    // `?update`: 0.4.0 downloaded and ready (#772).
    update_check: () =>
      query.has("update")
        ? { kind: "newer", version: "0.4.0", line: null, published: 0, downloaded: true, silent: true }
        : { kind: "current", silent: true },
    newest_version: () => "0.4.4",
    autostart_state: () => (startup === "none" ? null : { on: startsAtSignIn, ignored_by: startup === "hyprland" ? "Hyprland" : null }),
    autostart_set: (args) => {
      desktop.note(`autostart:${String(args.on)}`);
      // The shell answers with a sentence when the computer says no.
      if (startup === "refuse") throw "This computer didn't allow it.";
      if (startup !== "ignores") startsAtSignIn = args.on === true;
      return { on: startsAtSignIn, ignored_by: startup === "hyprland" ? "Hyprland" : null };
    },
    // A theme saved as a file (#1106): the words are kept for the spec to
    // read. `?nosave` is a computer that won't have it.
    theme_save: async (args) => {
      if (query.has("slowsave")) await new Promise((saved) => window.addEventListener("themesaved", saved, { once: true }));
      if (query.has("nosave")) throw "There's no room left to save it.";
      document.body.dataset.themefile = String(args.text);
      return { name: `${String(JSON.parse(String(args.text)).name)} - Linger theme.json`, folder: "Downloads" };
    },
    "plugin:opener|open_url": (args) => desktop.note(`open:${String(args.url)}`),
    voice_talk_key_reach: () => {
      if (!query.has("macinput")) return null;
      desktop.note("talkreach");
      // As the shell does: "not allowed" is remembered for the rest of the
      // run. Only Settings' own questions are played here; the shell also
      // remembers one it saw when voice started watching for the key.
      if (!macAllows) macRefused = true;
      return !macAllows ? { kind: "permission" } : macRefused ? { kind: "reopen" } : { kind: "anywhere" };
    },
    voice_devices: () => ({ inputs: ["Built-in microphone"], outputs: ["Headphones"], default_input: "Built-in microphone", default_output: "Headphones" }),
    // The microphone test (#907). `?mictest` says how it goes: `voice`,
    // `quiet` or `nothing` is what the shell heard; `busy`, nothing, from the
    // default standing in for a microphone that wouldn't open; `invoice`,
    // that Linger is in voice; `nomic`, that no microphone opened. The shell's part is
    // played out in a moment: levels, then the verdict, then "done" (at once
    // for nothing, which isn't played back).
    mic_test_start: (args) => {
      desktop.note(`mictest:start:${String(args.input)}:${String(args.output)}`);
      const how = query.get("mictest") ?? "voice";
      if (how === "invoice") throw "You're in voice. Leave it to test your microphone: the test plays out loud, and the room would hear it.";
      if (how === "nomic") throw "no input device";
      // `joined`: voice was joined while it listened, so nothing is played.
      // `nospeakers`: it listened, and the speakers wouldn't open.
      if (how === "joined" || how === "nospeakers") {
        const why =
          how === "joined"
            ? "You're in voice. Leave it to test your microphone: the test plays out loud, and the room would hear it."
            : "Linger heard you, but couldn't play it back: the speakers wouldn't open. Check the Speakers picked above.";
        window.setTimeout(() => {
          desktop.deliver("mictest:cut", why);
          desktop.deliver("mictest:done", null);
        }, 200);
        return null;
      }
      for (const [at, level] of [0.2, 0.7, 0.4].entries()) window.setTimeout(() => desktop.deliver("mictest:level", level), 40 + at * 40);
      // `joinedplaying`: voice is joined once it's playing back, which cuts it off.
      if (how === "joinedplaying") {
        window.setTimeout(() => {
          desktop.deliver("mictest:heard", { heard: "voice", stood_in: false });
          window.setTimeout(() => {
            desktop.deliver("mictest:cut", "You're in voice. Leave it to test your microphone: the test plays out loud, and the room would hear it.");
            desktop.deliver("mictest:done", null);
          }, 150);
        }, 200);
        return null;
      }
      // `?mictest=...&hold`: it listens until Stop is pressed.
      if (!query.has("hold")) window.setTimeout(() => micTestOver(how), 400);
      return null;
    },
    mic_test_stop: () => {
      desktop.note("mictest:stop");
      micTestOver(query.get("mictest") ?? "voice");
      return null;
    },
  },
  routes: (method, path, url, body) => {
    const aboutCode = deviceLinks.routes(method, path, body);
    if (aboutCode) return aboutCode;
    // The other servers answer from the shared fake: their names, and where you're signed in (#1085).
    if (url.origin !== SERVER) return path === "/me/sign-ins" ? json({ sign_ins: signIns }) : null;
    if (path === "/health" && method === "GET") return json({ ok: true, version: query.get("serverVersion") ?? "0.4.4" });
    if (path === "/server" && method === "GET") return json(info);
    if (path === "/server" && method === "PATCH") {
      info = { ...info, name: String(body.name ?? info.name), accent_key: (body.accent_key ?? null) as ServerInfo["accent_key"] };
      return json(info);
    }
    if (path === "/me" && method === "PATCH") {
      const asked = typeof body.display_name === "string" ? body.display_name : null;
      if (asked !== null && night.users.some((user) => user.id !== me.id && user.display_name.toLowerCase() === asked.toLowerCase())) {
        const message = "Someone here already goes by a name that looks like that. Try something a little different.";
        return json({ error: { code: "DISPLAY_NAME_TAKEN", message, retry_after_ms: null } }, 409);
      }
      return json({ ...me, display_name: asked ?? me.display_name });
    }
    if (path === "/invites" && method === "GET") return json(invites);
    if (path === "/users/removed") return json([]);
    if (path === "/me/sign-ins" && !query.has("oldserver")) {
      return query.has("lost") ? json({ error: { code: "INTERNAL", message: "The server couldn't answer just now.", retry_after_ms: null } }, 500) : json({ sign_ins: signIns });
    }
    const ended = /^\/me\/sign-ins\/([^/]+)$/.exec(path);
    if (ended && method === "DELETE") {
      const id = decodeURIComponent(ended[1] ?? "");
      desktop.note(`end ${id}`);
      signIns = signIns.filter((one) => one.id !== id);
      return new Response(null, { status: 204 });
    }
    const unblock = /^\/me\/blocks\/([^/]+)$/.exec(path);
    if (unblock && method === "DELETE") {
      desktop.note(`unblock ${decodeURIComponent(unblock[1] ?? "")}`);
      blocked = blocked.filter((id) => id !== decodeURIComponent(unblock[1] ?? ""));
      shareSafety();
      return new Response(null, { status: 204 });
    }
    const message = /^\/messages\/([^/]+)$/.exec(path);
    if (message && method === "DELETE") {
      desktop.note(`delete ${decodeURIComponent(message[1] ?? "")}`);
      return new Response(null, { status: 204 });
    }
    const report = /^\/reports\/([^/]+)$/.exec(path);
    if (report && method === "DELETE") {
      desktop.note(`close ${decodeURIComponent(report[1] ?? "")}`);
      reports = (reports ?? []).filter((held) => held.id !== decodeURIComponent(report[1] ?? ""));
      shareSafety();
      return new Response(null, { status: 204 });
    }
    return null;
  },
});

declare global {
  interface Window {
    shell?: {
      /** Settings asked for again while open, on a section, and on one of your servers if one's named (#719). */
      section: (key: string | null, server?: string) => void;
      /** The list window says a server was signed out of. */
      signedOut: (server: string) => void;
      /** The list window says your servers' order or Quiet changed. */
      prefs: (prefs: { order: string[]; quiet: string[] }) => void;
      /** The list window says where an update is, or how it went (#794 review, #1097). */
      updateSaid: (said: Omit<UpdateSaid, "v">) => void;
      /** The list window says which saved servers it hasn't reached yet, the `n`th time that changed (#1040). */
      waiting: (servers: string[], n: number) => void;
      /** The person turns Linger on or off under macOS's Input Monitoring, in System Settings (#1061). */
      allowTalkKey: (on: boolean) => void;
    };
  }
}
window.shell = {
  section: (key, server) => desktop.deliver("next:section", { section: key, server: server ?? null }),
  signedOut: (server) => desktop.deliver("next:signedout", { v: 1, server }),
  prefs: (prefs) => desktop.deliver("next:serverprefs", { v: 1, prefs }),
  updateSaid: (said) => desktop.deliver("next:update-said", { v: 1, ...said }),
  waiting: (servers, n) => desktop.deliver("next:waiting", { v: 1, owner: "main", n, servers }),
  allowTalkKey: (on) => {
    macAllows = on;
  },
};

// What every other window hears while a theme is being made (#1107).
void listen<{ theme: string | null }>("next:trying", ({ payload }) => {
  document.body.dataset.trying = payload.theme === null ? "none" : String(JSON.parse(payload.theme).colors.background);
});

const root = document.getElementById("root");
if (!root) throw new Error("missing #root");
createRoot(root).render(
  <StrictMode>
    <SettingsWindow />
  </StrictMode>,
);
