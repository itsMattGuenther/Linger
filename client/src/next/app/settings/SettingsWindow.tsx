import { invoke, isTauri } from "@tauri-apps/api/core";
import { copyText } from "../../core/copy";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from "react";
import type { Invite } from "../../../generated/Invite";
import type { SignInLinkMade } from "../../../generated/SignInLinkMade";
import type { Room } from "../../../generated/Room";
import type { ServerInfo } from "../../../generated/ServerInfo";
import type { User } from "../../../generated/User";
import { displayNameRequest, lookAlikeIn, type NameSaid } from "../../../lib/account";
import { ApiError, type AuthedApi, PublicApi, TransportError } from "../../../lib/api";
import { placeWords } from "../../../lib/boards";
import { change as changePush, onPhonePush, phonePush, pushSupport, turnOff as pushOff, turnOn as pushOn } from "../../../lib/push";
import { emojiPicture } from "../../../lib/emoji/picture";
import { uploadFile } from "../../../lib/upload";
import { useNow } from "../../../lib/clock";
import { type ExportPhase, runExport } from "../../../lib/export";
import { openExternal } from "../../../lib/external";
import { nameless } from "../../../lib/gone";
import { closeReport, type GatewayState, saveDisplayName, saveStatus, saveStyle, saveTimeZone, setBlocked, useServers } from "../../../lib/gateway";
import { hostsHere, inviteUrl, moveRoom, signInLinkProblem, signInLinkWords, signInUrl } from "../../../lib/host";
import { type TalkKeyReach, talkKeyReach, type VoiceDeviceList, voiceDevices } from "../../../lib/ipc";
import { localTimeProblem } from "../../../lib/localTime";
import { loadNormalize, saveNormalize } from "../../../lib/normalize";
import { loadSoundPrefs, playPreview, saveSoundPrefs, type SoundPrefs } from "../../../lib/sound";
import {
  appVersion,
  checkForUpdate,
  HOST_BACKUP_GUIDE_URL,
  HOST_UPDATE_GUIDE_URL,
  newestVersion,
  releaseNotesUrl,
  type ServerVersion,
  serverVersionLine,
  type UpdateCheck,
} from "../../../lib/updates";
import { loadVoicePrefs, onWindows, saveVoicePrefs, type VoicePrefs } from "../../../lib/voice";
import { MIC_TEST_IDLE, type MicTester, micTestNext, micTestProblem, shellMicTester } from "../../core/micTest";
import { ask, OWNER, PROTOCOL, tauriBus } from "../../core/bus";
import { UPDATE_SAID, type UpdateProgress, type UpdateSaid } from "../../core/updates";
import { loadArrivalCards, saveArrivalCards } from "../../core/arrivals";
import { loadDmAlerts, saveDmAlerts } from "../../core/dmAlerts";
import { refusal, setStartsAtSignIn, START_GUIDE_URL, type StartAtSignIn, startsAtSignIn, unanswered } from "../../core/autostart";
import { desktopOf, loadCloseList, saveCloseList } from "../../core/closing";
import { loadMode } from "../../core/conversations";
import { isSettingsKey } from "../../core/keys";
import type { Following } from "../../core/mirror";
import { inOrder, loadServerPrefs, prefsFrom, type ServerPrefs } from "../../core/serverPrefs";
import { moveShown } from "../../core/servers";
import { LET_IN, type LetInQuestion, NOTIFY, type NotifyQuestion, type Outcome, PASSWORD, type PasswordQuestion, SERVER_PREFS, type ServerPrefsMessage } from "../../core/share";
import { type AppIconShell, changeIcon, type IconLook } from "../../core/appIcon";
import { codeState, makeCode } from "../../core/deviceLink";
import { CHIMES, type SettingsKey, settingsKeys } from "../../core/settings";
import { askSignIns, endSignIn } from "../../core/signIns";
import { presenceOf } from "../../core/chat/conversation";
import { Button, Spinner } from "../../kit";
import { announceAppearance, loadHideReactions, loadOneLine, loadScale, loadTextSize, saveHideReactions, saveOneLine, saveScale, saveTextSize, tryTheme } from "../../core/appearance";
import { changeTheme, freeName, keepTheme, loadTheme, removeTheme, saveTheme, startingColors, type ThemeId, THEMES, yours } from "../../core/theme";
import { themeFileText } from "../../core/themeFile";
import { type Reporter, startReporting, windowTarget } from "../../core/report";
import { useFollowing } from "../useFollowing";
import { hostOf, useServerInfos } from "../useServerInfos";
import { WindowMessage } from "../WindowMessage";
import type { DeviceCodes } from "./AddDevice";
import type { AppearanceChoice } from "./AppearanceSection";
import type { ServerEntry } from "./ServersSection";
import { SettingsView } from "./SettingsView";
import type { Making } from "./ThemeMaker";

/** A scope with every section in it, to check a section key against. */
const EVERY_SECTION = { hosting: "any", severalServers: true, windows: true };

/** The section asked for in the address (src-tauri/src/window.rs, `next_open_settings`). */
function sectionOf(search: string): SettingsKey | undefined {
  const wanted = new URLSearchParams(search).get("section");
  return settingsKeys(EVERY_SECTION).find((key) => key === wanted);
}

/** The server asked for in the address, if any (#719): Settings shows it only if you're signed in to it. */
function serverOf(search: string): string | undefined {
  return new URLSearchParams(search).get("server") ?? undefined;
}

/** What Settings is asked to show while it's open: a section, one of your servers, or both (`next:section`). */
export interface SettingsAsked {
  section: string | null;
  server: string | null;
}

/**
 * What holds Settings, and how it reaches the list window (the owner): a
 * window of its own, over the shell's events, or the phone's one window,
 * which is the owner itself (SPEC §4.15, `ListWindow`).
 */
export interface SettingsHolder {
  following: Following;
  /** Turn a notification rule on or off: only the owner may (NOTIFY). */
  notify(question: NotifyQuestion): Promise<Outcome>;
  /** Change your password: only the owner may, since it signs straight back in (PASSWORD). */
  password(question: PasswordQuestion): Promise<Outcome>;
  /** Let a device in, or don't: only the owner holds the sign-in that proves it's you (LET_IN, #1086). */
  letIn(question: LetInQuestion): Promise<Outcome>;
  /** Hear a section, or a server, asked for again while Settings is open. Answers how to stop. */
  onSection(heard: (asked: SettingsAsked) => void): () => void;
  /** Hear your servers' order and Quiet change (SERVER_PREFS). Answers how to stop. */
  onServerPrefs(heard: (message: ServerPrefsMessage) => void): () => void;
  /** Close Settings: its window, or back to the list. */
  close(): void;
  /** Whether Settings draws a close button of its own. */
  closable: boolean;
  /** The section it opens on. */
  section?: SettingsKey;
  /** With several servers, the one it opens on (#719); the first in your order otherwise. */
  server?: string;
  /** The phone app: no Windows, no microphones and no updates, and Notifications are the phone's (SPEC §4.15, #830). */
  phone: boolean;
  /** The phone's home screen icon (#961): only the phone app has one to pick. */
  appIcon?: AppIconShell;
}

/** Listen on the shell's events, and answer how to stop even before the listening has started. `ready`: it has. */
function listening<T>(event: string, heard: (payload: T) => void, ready?: () => void): () => void {
  if (!isTauri()) return () => undefined;
  let stop: (() => void) | null = null;
  let gone = false;
  void tauriBus()
    .listen<T>(event, heard)
    .then((unlisten) => {
      if (gone) {
        unlisten();
        return;
      }
      stop = unlisten;
      ready?.();
    });
  return () => {
    gone = true;
    stop?.();
  };
}

/** Settings in a window of its own: it reaches the list window over the shell's events. */
function windowHolder(following: Following): SettingsHolder {
  return {
    following,
    notify: (question) => ask<Outcome>(tauriBus(), OWNER, NOTIFY, question, 30_000),
    password: (question) => ask<Outcome>(tauriBus(), OWNER, PASSWORD, question, 30_000),
    letIn: (question) => ask<Outcome>(tauriBus(), OWNER, LET_IN, question, 30_000),
    // Asked for again while open: window.rs emits `next:section`.
    onSection: (heard) => listening<SettingsAsked>("next:section", heard),
    onServerPrefs: (heard) => listening<ServerPrefsMessage>(SERVER_PREFS, heard),
    close: () => {
      if (isTauri()) void getCurrentWindow().close();
    },
    closable: isTauri(),
    section: sectionOf(window.location.search),
    server: serverOf(window.location.search),
    phone: false,
  };
}

/**
 * The Settings window: a viewer (docs/design/architecture.md). It follows the
 * list window's connection and saves through its borrowed sign-in; what only
 * the owner may do (notification rules, a password change, signing out,
 * presence when you go away) it asks the list window for.
 */
export function SettingsWindow() {
  const held = useFollowing();
  const following = held.kind === "ready" ? held.following : null;
  const holder = useMemo(() => (following ? windowHolder(following) : null), [following]);
  if (held.kind === "waiting") {
    return (
      <WindowMessage>
        <Spinner />
        <span>Opening Settings…</span>
      </WindowMessage>
    );
  }
  if (held.kind === "lost") {
    return (
      <WindowMessage>
        <span>The list window didn't answer.</span>
        <span className="nx-window-hint">Close Settings and open it again from the list.</span>
        <Button size="sm" onClick={held.retry}>
          Try again
        </Button>
      </WindowMessage>
    );
  }
  return holder ? <Settings holder={holder} /> : null;
}

/** A request's failure as a sentence for the person. */
function inWords(error: unknown, fallback: string): string {
  return error instanceof ApiError || error instanceof TransportError ? error.message : fallback;
}

/** Run a save and say how it went: the problem in words, or null. */
async function said(work: Promise<unknown>, fallback: string): Promise<string | null> {
  try {
    await work;
    return null;
  } catch (error: unknown) {
    return inWords(error, fallback);
  }
}

/** A name's save, as `said`, except that a name looking like somebody's here (#574) is said on the name field. */
async function nameSaid(work: Promise<unknown>, fallback: string): Promise<NameSaid> {
  try {
    await work;
    return null;
  } catch (error: unknown) {
    const onName = lookAlikeIn(error);
    return onName === null ? inWords(error, fallback) : { onName };
  }
}

/** Settings, wherever it's held (`SettingsHolder`). */
export function Settings({ holder }: { holder: SettingsHolder }) {
  const { following, phone } = holder;
  const { apis, intend } = following;
  const servers = useServers();
  const now = useNow();
  // Bumped when a server is signed out of or in to, so what's shown is worked out again.
  const [signedOuts, setSignedOuts] = useState(0);
  // Your servers' order and Quiet are the list window's: Settings asks it to
  // change them, and it says whenever they have changed (SERVER_PREFS).
  const [serverPrefs, setServerPrefs] = useState<ServerPrefs>(() => loadServerPrefs(localStore()));
  // With several, each with its own you, the one whose you, account and
  // hosting Settings shows (#719): the one asked for, or picked, while
  // you're signed in to it, and otherwise the first in your order.
  const [picked, setPicked] = useState<string | undefined>(holder.server);
  const [server, api] = useMemo((): [string, AuthedApi] | [null, null] => {
    void signedOuts;
    const chosen = picked === undefined ? undefined : apis.get(picked);
    if (picked !== undefined && chosen) return [picked, chosen];
    const [first] = inOrder(
      [...apis.keys()].map((baseUrl) => ({ baseUrl })),
      serverPrefs.order,
    );
    const firstApi = first ? apis.get(first.baseUrl) : undefined;
    return first && firstApi ? [first.baseUrl, firstApi] : [null, null];
  }, [apis, signedOuts, picked, serverPrefs.order]);
  const state: GatewayState | undefined = server === null ? undefined : servers[server];
  // This phone's notifications from the picked server (#830): kept on the phone.
  const push = useSyncExternalStore(onPhonePush, () => phonePush(server ?? ""));
  const [section, setSection] = useState<{ key: SettingsKey | undefined; asked: number }>({ key: holder.section, asked: 0 });

  // Presence: typing or moving in Settings is you being here (core/report.ts).
  const reporter = useRef<Reporter | null>(null);
  useEffect(() => {
    const reporting = startReporting(intend, windowTarget());
    reporter.current = reporting;
    return () => {
      reporting.stop();
      if (reporter.current === reporting) reporter.current = null;
    };
  }, [intend]);

  const closeWindow = useCallback(() => {
    reporter.current?.stop();
    holder.close();
  }, [holder]);

  // Signed out of a server: Settings shows what's left, or closes with nothing
  // left. Signed in to one: it shows that one too.
  useEffect(() => {
    const out = following.onSignedOut(() => {
      if (following.apis.size === 0) closeWindow();
      else setSignedOuts((count) => count + 1);
    });
    const joined = following.onSignedIn(() => setSignedOuts((count) => count + 1));
    return () => {
      out();
      joined();
    };
  }, [following, closeWindow]);

  // Asked for again while open: show that section, on that server if one's named.
  useEffect(
    () =>
      holder.onSection((asked) => {
        const wanted = settingsKeys(EVERY_SECTION).find((one) => one === asked.section);
        if (typeof asked.server === "string") setPicked(asked.server);
        setSection((held) => ({ key: wanted ?? held.key, asked: held.asked + 1 }));
      }),
    [holder],
  );

  // A theme being made (#1107): every window wears it, and nothing's saved.
  // Kept here, so looking at another section leaves it as it was.
  const [making, setMaking] = useState<Making | null>(null);
  const makingNow = useRef(false);
  useEffect(() => {
    makingNow.current = making !== null;
    tryTheme(making?.colors ?? null);
  }, [making]);
  useEffect(() => () => tryTheme(null), []);

  // Escape closes Settings when nothing inside it wanted Escape first, and
  // never from inside a text box, where it means "never mind this edit" and
  // closing would throw away what you typed. Ctrl+, (which opens it) does
  // nothing more here.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isSettingsKey(event)) event.preventDefault();
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const focused = document.activeElement;
      const typing = focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement || (focused instanceof HTMLElement && focused.isContentEditable);
      if (typing) {
        focused.blur();
        return;
      }
      // Nor with a theme half made: Cancel is there for that.
      if (makingNow.current) return;
      closeWindow();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [closeWindow]);

  useEffect(
    () =>
      holder.onServerPrefs((message) => {
        if (message.v === PROTOCOL) setServerPrefs(prefsFrom(message.prefs));
      }),
    [holder],
  );
  const askServerPrefs = (next: ServerPrefs) => {
    setServerPrefs(next);
    void intend({ kind: "serverprefs", order: next.order, quiet: next.quiet }).catch(() => undefined);
  };
  const infos = useServerInfos(apis);
  const addServer = () => {
    void intend({ kind: "addserver" }).catch(() => undefined);
    closeWindow();
  };
  // Saved servers the list window hasn't reached since Linger started
  // (#1040): listed in Servers, by address, so one that has shut down can be
  // signed out of. One that has just come back is the list's again.
  const waiting = useSyncExternalStore(
    useCallback((changed: () => void) => following.onWaiting(changed), [following]),
    () => following.waiting,
  );
  const unreached = waiting.filter((baseUrl) => !apis.has(baseUrl));
  // Every saved server, in your order, the ones not reached yet included.
  const everyServer = inOrder(
    [...apis.keys(), ...unreached].map((baseUrl) => ({ baseUrl })),
    serverPrefs.order,
  ).map(({ baseUrl }) => baseUrl);
  const listed = everyServer.flatMap((baseUrl): ServerEntry[] => {
    if (!apis.has(baseUrl)) return [{ id: baseUrl, name: hostOf(baseUrl), accent: null, me: null }];
    const me = servers[baseUrl]?.me;
    if (!me) return [];
    const info = infos[baseUrl];
    return [{ id: baseUrl, name: info?.name ?? hostOf(baseUrl), accent: info?.accent ?? null, me, quiet: serverPrefs.quiet.includes(baseUrl) }];
  });
  // The ones whose you Settings can show: the server picker's.
  const signedInTo = listed.filter((entry) => entry.me !== null);

  // This computer's preferences: read once, saved as they change.
  const [sound, setSound] = useState<SoundPrefs>(loadSoundPrefs);
  const [voice, setVoice] = useState<VoicePrefs>(loadVoicePrefs);
  const [theme, setTheme] = useState<ThemeId>(loadTheme);
  const [themesKept, setThemesKept] = useState(yours);
  const [plain, setPlain] = useState<boolean>(loadNormalize);
  const [oneLine, setOneLine] = useState<boolean>(loadOneLine);
  const [hideReactions, setHideReactions] = useState<boolean>(loadHideReactions);
  const [scale, setScale] = useState<number>(loadScale);
  const [textSize, setTextSize] = useState<number>(loadTextSize);
  // The look on the phone's home screen (#961): the phone says which, and
  // the picker shows once it has.
  const appIcon = holder.appIcon;
  const [icon, setIcon] = useState<IconLook | null>(null);
  const [iconRefused, setIconRefused] = useState(false);
  // Which change is the latest, so a slow one that failed puts back only its
  // own, and none lands after Settings has closed.
  const iconChange = useRef(0);
  useEffect(() => {
    if (!appIcon) return;
    let live = true;
    void appIcon.current().then((look) => {
      if (live) setIcon(look);
    });
    return () => {
      live = false;
      iconChange.current++;
    };
  }, [appIcon]);
  // An Appearance choice storage refuses isn't made: the setting stays as it
  // was, and Settings says so under it (#782). One that saves goes to every window.
  const [unsaved, setUnsaved] = useState<AppearanceChoice | null>(null);
  const appearanceSaved = (choice: AppearanceChoice, saved: boolean): boolean => {
    setUnsaved(saved ? null : choice);
    if (saved) announceAppearance();
    return saved;
  };
  const [mode, setMode] = useState(() => loadMode(localStore()));
  const [closeList, setCloseList] = useState(() => loadCloseList(localStore()));
  const [arrivalCards, setArrivalCards] = useState(() => loadArrivalCards(localStore()));
  const [dmAlerts, setDmAlerts] = useState(() => loadDmAlerts(localStore()));
  const [devices, setDevices] = useState<VoiceDeviceList | null | "looking">(isTauri() ? "looking" : null);
  useEffect(() => {
    if (!isTauri()) return;
    let alive = true;
    void voiceDevices()
      .then((list) => alive && setDevices(list))
      .catch(() => alive && setDevices(null));
    return () => {
      alive = false;
    };
  }, []);

  // The microphone test (#907): the shell runs it and says how it goes.
  const [micTest, micTestHappened] = useReducer(micTestNext, MIC_TEST_IDLE);
  const micTester = useRef<MicTester | null>(null);
  useEffect(() => {
    if (!isTauri()) return;
    const tester = shellMicTester(micTestHappened);
    micTester.current = tester;
    return () => {
      micTester.current = null;
      tester.dispose();
    };
  }, []);

  // How far the talk key reaches here (#500), with the chosen key named for
  // Hyprland's bind line: asked again when another key is picked, and, on a
  // Mac (#1061), each time Settings comes back to the front, since System
  // Settings is where Input Monitoring is turned on, or off again.
  const [talkReach, setTalkReach] = useState<TalkKeyReach | null>(null);
  const [reachAsked, setReachAsked] = useState(0);
  const onMac = desktopOf(navigator.userAgent) === "mac";
  useEffect(() => {
    if (!onMac) return;
    const again = () => setReachAsked((asked) => asked + 1);
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, [onMac]);
  useEffect(() => {
    if (!isTauri()) return;
    let alive = true;
    void talkKeyReach(voice.pushToTalkKey)
      .then((reach) => alive && setTalkReach(reach))
      .catch(() => alive && setTalkReach(null));
    return () => {
      alive = false;
    };
  }, [voice.pushToTalkKey, reachAsked]);

  // Each server's own details, for its name and the host's settings, kept
  // under the server they came from (#719): an answer that comes back after
  // another server was picked, a save's say, shows only under its own.
  const [details, setDetails] = useState<Readonly<Record<string, ServerInfo>>>({});
  const info = server === null ? null : (details[server] ?? null);
  const keepDetails = useCallback((at: string, got: ServerInfo) => setDetails((held) => ({ ...held, [at]: got })), []);
  useEffect(() => {
    if (!api || server === null) return;
    const at = server;
    const abort = new AbortController();
    void api
      .serverInfo(abort.signal)
      .then((got) => keepDetails(at, got))
      .catch(() => undefined);
    return () => abort.abort();
  }, [api, server, keepDetails]);

  // Updates and the archive: how each stands.
  const [version, setVersion] = useState<string | null>(null);
  const [check, setCheck] = useState<UpdateCheck | null>(null);
  const [looking, setLooking] = useState(false);
  const [updateStep, setUpdateStep] = useState<UpdateProgress | null>(null);
  const [updateProblem, setUpdateProblem] = useState<string | null>(null);
  const checkAgain = useCallback(() => {
    setLooking(true);
    void checkForUpdate()
      .then(setCheck)
      .finally(() => setLooking(false));
  }, []);
  useEffect(() => {
    void appVersion().then(setVersion);
    // A phone app has no update check to ask (SPEC §4.15).
    if (!phone) checkAgain();
  }, [checkAgain, phone]);
  // Where an update is, from the list window, which does it (#794 review,
  // #1097): waiting while you're in voice, downloading, installing; then why
  // it didn't happen, and the button back. Gone well, Linger restarts and
  // there's nothing to say.
  useEffect(
    () =>
      listening<UpdateSaid>(
        UPDATE_SAID,
        (said) => {
          if (said.v !== PROTOCOL) return;
          setUpdateStep(said.step);
          setUpdateProblem(said.problem);
          if (said.step === null && said.problem === null) checkAgain();
        },
        // Pressed before this window opened: the list says again where it is.
        // Asked once this is listening, or the answer could come too soon.
        () => {
          if (!phone) void intend({ kind: "updatestep" }).catch(() => undefined);
        },
      ),
    [checkAgain, intend, phone],
  );
  // Starting at sign-in: what the computer says, asked when the window opens
  // and answered again after every change (core/autostart.ts).
  const [startup, setStartup] = useState<StartAtSignIn | null>(null);
  useEffect(() => {
    let alive = true;
    void startsAtSignIn().then(
      (now) => {
        if (alive && now !== null) setStartup({ on: now.on, ignoredBy: now.ignored_by, changing: false, problem: null });
      },
      (error: unknown) => {
        if (alive) setStartup({ on: false, ignoredBy: null, changing: false, problem: unanswered(error) });
      },
    );
    return () => {
      alive = false;
    };
  }, []);
  const changeStartup = useCallback((wanted: boolean) => {
    setStartup((held) => held && { ...held, changing: true, problem: null });
    void setStartsAtSignIn(wanted).then(
      (now) => setStartup({ on: now.on, ignoredBy: now.ignored_by, changing: false, problem: null }),
      async (error: unknown) => {
        // Show what the computer has now, whatever went wrong on the way.
        const now = await startsAtSignIn().catch(() => null);
        setStartup((held) => ({
          on: now?.on ?? held?.on ?? false,
          ignoredBy: now?.ignored_by ?? held?.ignoredBy ?? null,
          changing: false,
          problem: refusal(wanted, error),
        }));
      },
    );
  }, []);
  // Each server's archive is its own (#719): one started on a server keeps
  // going while another is picked, and is still there when it's picked again.
  const [archives, setArchives] = useState<Readonly<Record<string, ExportPhase>>>({});
  // An export in flight stops asking when the window closes.
  const exportAbort = useRef(new AbortController());
  useEffect(() => {
    const abort = new AbortController();
    exportAbort.current = abort;
    return () => abort.abort();
  }, []);

  // The host's lists, read when the window opens: the host's, or a
  // co-host's, who has the same Hosting sections (#424).
  // Kept under their server, as its details are: a list read again after
  // another server was picked lands under the one it's from.
  const hosting = hostsHere(state?.me);
  const [invitesHeld, setInvitesHeld] = useState<Readonly<Record<string, Invite[]>>>({});
  const [removedHeld, setRemovedHeld] = useState<Readonly<Record<string, User[]>>>({});
  const invites = server === null ? null : (invitesHeld[server] ?? null);
  const removed = server === null ? null : (removedHeld[server] ?? null);
  const readHostLists = useCallback(() => {
    if (!api || !hosting || server === null) return;
    const at = server;
    const keepInvites = (list: Invite[]) => setInvitesHeld((held) => ({ ...held, [at]: list }));
    const keepRemoved = (list: User[]) => setRemovedHeld((held) => ({ ...held, [at]: list }));
    void api.invites().then(keepInvites, () => keepInvites([]));
    void api.removedUsers().then(keepRemoved, () => keepRemoved([]));
  }, [api, hosting, server]);
  useEffect(readHostLists, [readHostLists]);

  // The last sign-in link somebody made you (#581), for a line under your
  // password. A server from before them has no such list: nothing shows.
  const [madeForMe, setMadeForMe] = useState<SignInLinkMade | null>(null);
  useEffect(() => {
    setMadeForMe(null);
    if (!api) return;
    const abort = new AbortController();
    api.mySignInLinks(abort.signal).then(
      (made) => setMadeForMe(made[0] ?? null),
      () => setMadeForMe(null),
    );
    return () => abort.abort();
  }, [api]);

  // Where you're signed in there (#1085): asked when Account & App shows it.
  const signIns = useMemo(() => api && { ask: () => askSignIns(api), end: (id: string) => endSignIn(api, id) }, [api]);

  // Adding another of your devices there (#1086). The same functions while the
  // sign-in is, since the block goes on asking what became of its code.
  const codes = useMemo(
    (): DeviceCodes | null =>
      api && server
        ? {
            make: () => makeCode(api),
            look: () => codeState(api),
            answer: (code, allow) => askOwner(holder.letIn({ server, code, allow }), "Couldn't reach the list window."),
            stop: () => said(api.stopDeviceLink(), "Couldn't stop that code."),
          }
        : null,
    [api, server, holder],
  );

  // Which release the server runs, and the newest there is, so a host hears
  // when theirs is behind (#314). The server says on /health, which needs no
  // sign-in and every server answers; nobody but the host is asked or told.
  // Not a co-host: running the server machine isn't the app's (#424).
  const host = state?.me?.is_host === true;
  const [serverVersion, setServerVersion] = useState<ServerVersion>({ kind: "looking" });
  const [newest, setNewest] = useState<string | null>(null);
  useEffect(() => {
    if (!server || !host) return;
    const abort = new AbortController();
    setServerVersion({ kind: "looking" });
    new PublicApi(server).healthReport(abort.signal).then(
      (report) => setServerVersion({ kind: "known", version: report.version }),
      () => {
        if (!abort.signal.aborted) setServerVersion({ kind: "unknown" });
      },
    );
    return () => abort.abort();
  }, [server, host]);
  useEffect(() => {
    if (!host) return;
    let alive = true;
    newestVersion().then(
      (version) => alive && setNewest(version),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [host]);

  if (!state || !api || !signIns || !codes || !server || !state.me) {
    return (
      <WindowMessage onClose={closeWindow}>
        <Spinner />
        <span>Waiting for the server…</span>
      </WindowMessage>
    );
  }
  const me = state.me;
  const serverName = info?.name ?? new URL(server).host;
  // The rooms and the boards, which share one order (SPEC §4.21): what
  // Hosting orders, and what notifications are chosen for.
  const places: Room[] = [...state.rooms, ...state.boards].filter((room) => room.archived_at === null).sort((a, b) => a.position - b.position);

  return (
    <SettingsView
      phone={phone}
      key={section.asked}
      initialSection={section.key}
      onClose={holder.closable ? closeWindow : undefined}
      serverPicker={
        signedInTo.length > 1
          ? { servers: signedInTo.map(({ id, name, accent }) => ({ id, name, accent })), current: server, onPick: setPicked }
          : undefined
      }
      profile={{
        me,
        plainNames: plain,
        actions: {
          saveName: (name) => nameSaid(saveDisplayName(api, displayNameRequest(name)), "Couldn't save your name."),
          saveStatus: async (status) => {
            const problem = await said(saveStatus(api, status), "Couldn't save your status.");
            // Going away or coming back is presence too, which the list window keeps.
            if (problem === null) void intend({ kind: "away", server, message: status.away_message ?? null }).catch(() => undefined);
            return problem;
          },
          saveStyle: (style) => said(saveStyle(api, { display_name: null, style, status: null, entrance_sound: null }), "Couldn't save your look."),
          // A server too old to keep the zone answers without it (#640), and that's said too.
          saveTimeZone: async (zone) => {
            try {
              return localTimeProblem(zone, await saveTimeZone(api, zone));
            } catch (error: unknown) {
              return inWords(error, zone === "" ? "Couldn't turn off your local time." : "Couldn't show your local time.");
            }
          },
        },
        openGuide: host ? () => openExternal(HOST_UPDATE_GUIDE_URL) : undefined,
      }}
      appearance={{
        // Applied as it's picked, here and in every other window (#964).
        theme: {
          value: theme,
          onChange: (value) => {
            if (appearanceSaved("theme", saveTheme(value))) setTheme(value);
          },
        },
        themeFiles: {
          yours: themesKept,
          keep: (opened) => {
            const id = keepTheme(opened);
            if (id === null) return false;
            setThemesKept(yours());
            if (appearanceSaved("theme", saveTheme(id))) setTheme(id);
            return true;
          },
          // The door goes on in its place. It's gone from the list first, so
          // even if that save is refused, no window can load it again.
          remove: (id) => {
            if (!removeTheme(id)) return false;
            setThemesKept(yours());
            saveTheme(loadTheme());
            announceAppearance();
            setTheme(loadTheme());
            return true;
          },
          save: phone || !isTauri() ? undefined : (chosen) => invoke<{ name: string; folder: string }>("theme_save", { text: themeFileText(chosen) }),
        },
        maker: phone
          ? undefined
          : {
              making,
              start: (from, changing) =>
                setMaking({ from: from.id, changing: changing ? from.id : null, name: changing ? from.name : freeName("My theme", new Set([...THEMES, ...yours()].map((each) => each.name))), colors: startingColors(from) }),
              onChange: setMaking,
              save: () => {
                if (!making) return false;
                const made = { name: making.name.trim(), colors: making.colors };
                const id = making.changing === null ? keepTheme(made) : changeTheme(making.changing, made) ? making.changing : null;
                if (id === null) return false;
                setThemesKept(yours());
                if (appearanceSaved("theme", saveTheme(id))) setTheme(id);
                setMaking(null);
                return true;
              },
              cancel: () => setMaking(null),
            },
        appIcon:
          appIcon && icon
            ? {
                value: icon,
                phone: appIcon.phone,
                // Shown at once; a phone that didn't change it goes back to
                // the one it shows, unless another change came since
                // (changeIcon). The first on Android closes the app before
                // it answers.
                onChange: (look) => {
                  const change = ++iconChange.current;
                  setIcon(look);
                  setIconRefused(false);
                  void changeIcon(appIcon, look, () => change === iconChange.current).then((answer) => {
                    if (!answer) return;
                    setIcon(answer.look);
                    setIconRefused(answer.refused);
                  });
                },
                refused: iconRefused,
              }
            : undefined,
        // A phone's window can't zoom, so it has Text size instead (SPEC §4.15).
        scale: phone
          ? undefined
          : {
              value: scale,
              onChange: (value) => {
                const saved = saveScale(value);
                if (saved !== null) setScale(saved);
                appearanceSaved("scale", saved !== null);
              },
            },
        // On top of the phone's own text size (#690, core/phone.ts).
        textSize: phone
          ? {
              value: textSize,
              onChange: (value) => {
                setTextSize(saveTextSize(value));
                announceAppearance();
              },
            }
          : undefined,
        plainNames: {
          value: plain,
          onChange: (value) => {
            if (appearanceSaved("plainNames", saveNormalize(value))) setPlain(value);
          },
        },
        reactions: {
          value: !hideReactions,
          onChange: (shown) => {
            if (appearanceSaved("reactions", saveHideReactions(!shown))) setHideReactions(!shown);
          },
        },
        // The phone's rows are sized for a thumb (SPEC §4.15).
        oneLine: phone
          ? undefined
          : {
              value: oneLine,
              onChange: (value) => {
                if (appearanceSaved("oneLine", saveOneLine(value))) setOneLine(value);
              },
            },
        unsaved,
      }}
      windows={{
        conversations: {
          value: mode,
          onChange: (value) => {
            setMode(value);
            void intend({ kind: "conversations", mode: value }).catch(() => undefined);
          },
        },
        closing: {
          value: closeList,
          onChange: (value) => {
            setCloseList(value);
            saveCloseList(localStore(), value);
            void intend({ kind: "tray", on: value === "tray" }).catch(() => undefined);
          },
        },
      }}
      sound={{
        sound,
        onSound: (prefs) => {
          saveSoundPrefs(prefs);
          setSound(prefs);
        },
        onPreview: (category) => {
          const cue = CHIMES.find((chime) => chime.category === category)?.cue;
          if (cue) void playPreview(cue);
        },
        voice,
        onVoice: (prefs) => {
          saveVoicePrefs(prefs);
          setVoice(prefs);
          // Push-to-talk and its key apply to the call you're in at once,
          // not at the next join: the list window keeps the voice seat (#231).
          if (prefs.pushToTalk !== voice.pushToTalk || prefs.pushToTalkKey !== voice.pushToTalkKey) {
            void intend({ kind: "voice.pushtotalk", on: prefs.pushToTalk, key: prefs.pushToTalkKey }).catch(() => undefined);
          }
          // So do the devices (#249).
          if (prefs.devices.input !== voice.devices.input || prefs.devices.output !== voice.devices.output) {
            void intend({ kind: "voice.devices", input: prefs.devices.input, output: prefs.devices.output }).catch(() => undefined);
          }
          // And the microphone's clean-up (#904): the list window tells the shell.
          if (prefs.cleanUp.level !== voice.cleanUp.level || prefs.cleanUp.noise !== voice.cleanUp.noise || prefs.cleanUp.echo !== voice.cleanUp.echo) {
            void intend({ kind: "voice.cleanup", ...prefs.cleanUp }).catch(() => undefined);
          }
        },
        devices,
        talkReach,
        ...(isTauri()
          ? {
              micTest,
              onMicTest: (go: "start" | "stop") => {
                const tester = micTester.current;
                if (!tester) return;
                if (go === "stop") return tester.stop();
                const asked = voice.devices;
                micTestHappened({ kind: "asked" });
                tester.start(asked.input, asked.output).then(
                  () => micTestHappened({ kind: "started" }),
                  (error: unknown) => micTestHappened({ kind: "refused", why: micTestProblem(error instanceof Error ? error.message : String(error), onWindows(), asked) }),
                );
              },
            }
          : {}),
        now,
      }}
      notifications={{
        people: state.users.filter((user) => user.id !== me.id),
        // A follow can be for a board, as for a room (PROTOCOL §5), and a
        // phone chooses a board's notifications as a room's (#992).
        rooms: places,
        rules: state.notifyRules,
        setRule: async (rule, on) => {
          return askOwner(holder.notify({ server, rule, on }), "Couldn't reach the list window.");
        },
        // On the phone, its own notifications (#830) in place of the
        // desktop's banners and arrival cards.
        ...(phone
          ? {
              phonePush: {
                support: pushSupport(info),
                state: push,
                turnOn: () => pushOn(api, server, info ?? {}),
                turnOff: () => pushOff(api, server),
                change: (edit) => changePush(api, server, info ?? {}, edit),
              },
            }
          : {
              arrivals: {
                on: arrivalCards,
                onChange: (on: boolean) => {
                  saveArrivalCards(localStore(), on);
                  setArrivalCards(on);
                },
              },
              dmAlerts: {
                on: dmAlerts,
                onChange: (on: boolean) => {
                  saveDmAlerts(localStore(), on);
                  setDmAlerts(on);
                },
              },
            }),
      }}
      account={{
        serverName,
        version,
        // Who you've blocked here (T-1605), by the names the server has for them.
        blocked: state
          ? {
              people: state.blocked.flatMap((id) => state.users.filter((user) => user.id === id)),
              unblock: (id) => said(setBlocked(api, id, false), "Couldn't unblock them."),
            }
          : undefined,
        changePassword: (current, next) => {
          return askOwner(holder.password({ server, current, next }), "Couldn't reach the list window.");
        },
        signInLink: madeForMe
          ? signInLinkWords(madeForMe, state?.users.find((user) => user.id === madeForMe.made_by)?.display_name ?? "The host", now)
          : null,
        // Where to sign in to this server elsewhere (#1059), from the address
        // the app signed in with, and a code that does without the password (#1086).
        addDevice: me ? { server, username: me.username, copy: copyText, codes } : undefined,
        signIns: { ...signIns, now },
        archive: {
          phase: archives[server] ?? { kind: "idle" },
          start: () => {
            const keep = (phase: ExportPhase) => setArchives((held) => ({ ...held, [server]: phase }));
            keep({ kind: "working", progress: 0 });
            void runExport(api, keep, exportAbort.current.signal);
          },
          download: (url) => openExternal(url),
        },
        // A phone app is updated by its store (SPEC §4.15).
        updates: phone
          ? undefined
          : {
              check,
              looking,
              step: updateStep,
              problem: updateProblem,
              checkAgain,
              // The list installs it (#772): it knows whether you're in voice,
              // and says where it is and how it went (UPDATE_SAID).
              install: () => {
                setUpdateStep({ kind: "starting" });
                setUpdateProblem(null);
                void intend({ kind: "update" }).catch(() => {
                  setUpdateStep(null);
                  setUpdateProblem("the list window didn't answer. Try again.");
                });
              },
              openNotes: (wanted) => openExternal(releaseNotesUrl(wanted)),
            },
        startAtSignIn: startup && !phone ? { ...startup, onChange: changeStartup, openGuide: () => openExternal(START_GUIDE_URL) } : undefined,
        openPage: (url) => openExternal(url),
        // Deleting your account here (#650). The server ends every sign-in it
        // had, so the app lets go of the server straight after; Settings
        // then shows what's left, or closes.
        deleteAccount: state?.me
          ? {
              host: state.me.is_host,
              outdated: !state.accountDeletion,
              selfDm: state.selfDm,
              run: async (password, everything) => {
                const problem = await said(api.deleteAccount({ password, everything }), "Couldn't delete your account.");
                if (problem === null) void intend({ kind: "signout", server }).catch(() => undefined);
                return problem;
              },
            }
          : undefined,
        signOut: () => {
          // The ones not reached yet first (#1040): the list window stops
          // sharing once the last connected server goes, and a word after
          // that would reach nobody.
          for (const one of [...unreached, ...apis.keys()]) void intend({ kind: "signout", server: one }).catch(() => undefined);
          closeWindow();
        },
        severalServers: everyServer.length > 1,
        addServer,
      }}
      servers={{
        servers: listed,
        copyAddress: copyText,
        // Within every server you're on, not just the ones shown: one Settings
        // can't draw yet keeps its place.
        onMove: (id, delta) =>
          askServerPrefs({
            ...serverPrefs,
            order: moveShown(
              everyServer,
              listed.map((entry) => entry.id),
              id,
              delta,
            ),
          }),
        onQuiet: (id, quiet) =>
          askServerPrefs({ ...serverPrefs, quiet: quiet ? [...serverPrefs.quiet.filter((one) => one !== id), id] : serverPrefs.quiet.filter((one) => one !== id) }),
        onSignOut: (id) => void intend({ kind: "signout", server: id }).catch(() => undefined),
        onProfile: (id) => {
          setPicked(id);
          setSection((held) => ({ key: "profile", asked: held.asked + 1 }));
        },
        onAddServer: addServer,
      }}
      hosting={
        hosting
          ? {
              serverName,
              cohost: !host,
              rooms: {
                rooms: places,
                boards: state.boardsOn,
                create: (room) =>
                  room.kind === "board"
                    ? said(api.createBoard({ slug: room.slug, name: room.name, topic: room.topic }), "Couldn't make the board.")
                    : said(api.createRoom({ slug: room.slug, name: room.name, topic: room.topic }), "Couldn't make the room."),
                update: (id, change) =>
                  said(
                    api.updateRoom(id, {
                      name: change.name,
                      topic: change.topic,
                      position: null,
                      ...(change.motd === undefined ? {} : { motd: change.motd }),
                      ...(change.reactions_off === undefined ? {} : { reactions_off: change.reactions_off }),
                    }),
                    "Couldn't save the room.",
                  ),
                move: (id, delta) =>
                  said(
                    (async () => {
                      // One at a time: the server moves one room per request.
                      for (const step of moveRoom(places, id, delta)) await api.updateRoom(step.id, { name: null, topic: null, position: step.position });
                    })(),
                    "Couldn't reorder the rooms.",
                  ),
                archive: (id) => said(api.archiveRoom(id), "Couldn't archive the room."),
              },
              invites: {
                invites,
                linkOf: (code) => inviteUrl(server, code),
                nameOf: (userId) => state.users.find((user) => user.id === userId)?.display_name ?? nameless(userId, new Set(state.deletedUsers)),
                now,
                create: async (choice) => {
                  try {
                    const made = await api.createInvite({ max_uses: choice.uses, expires_in_hours: choice.hours });
                    setInvitesHeld((held) => ({ ...held, [server]: [made, ...(held[server] ?? [])] }));
                    return { code: made.code, copied: await copyText(inviteUrl(server, made.code)) };
                  } catch (error: unknown) {
                    return { problem: inWords(error, "Couldn't make an invite.") };
                  }
                },
                copy: (code) => copyText(inviteUrl(server, code)),
                revoke: async (code) => {
                  const problem = await said(api.revokeInvite(code), "Couldn't revoke the link.");
                  if (problem === null) setInvitesHeld((held) => ({ ...held, [server]: (held[server] ?? []).filter((invite) => invite.code !== code) }));
                  return problem;
                },
              },
              // The server's own emoji (#359): the list follows `emoji.update`.
              emoji: {
                emoji: state.emoji,
                serverName,
                nameOf: (userId) => state.users.find((user) => user.id === userId)?.display_name ?? nameless(userId, new Set(state.deletedUsers)),
                add: async (file, name) => {
                  const ready = await emojiPicture(file);
                  if (typeof ready === "string") return ready;
                  try {
                    const picture = await uploadFile(api, ready);
                    await api.createEmoji({ name, attachment_id: picture.id });
                    return null;
                  } catch (error: unknown) {
                    return inWords(error, "Couldn't add the emoji.");
                  }
                },
                rename: (id, name) => said(api.renameEmoji(id, { name }), "Couldn't rename the emoji."),
                remove: (id) => said(api.removeEmoji(id), "Couldn't remove the emoji."),
                supported: state.ownEmoji,
                openGuide: host ? () => openExternal(HOST_UPDATE_GUIDE_URL) : undefined,
              },
              people: {
                members: state.users,
                meId: me.id,
                presenceOf: (userId) => presenceOf(state, userId),
                removed,
                remove: async (userId) => {
                  const problem = await said(api.removeUser(userId), "Couldn't remove them.");
                  if (problem === null) readHostLists();
                  return problem;
                },
                restore: async (userId) => {
                  const problem = await said(api.restoreUser(userId), "Couldn't let them back in.");
                  if (problem === null) readHostLists();
                  return problem;
                },
                // For somebody removed who asks (#650): they can't sign in to
                // delete their own. The host's alone, as sign-in links are.
                selfDm: state?.selfDm ?? false,
                deleteRemoved: host
                  ? async (userId, everything) => {
                      const problem = await said(api.deleteRemovedUser(userId, { everything }), "Couldn't delete their account.");
                      if (problem === null) readHostLists();
                      return problem;
                    }
                  : undefined,
                // A way back in for somebody who forgot their password
                // (#581). The host's alone: whoever holds a link can sign in
                // as that person, so a co-host isn't offered it, and the
                // server refuses one who asks anyway.
                makeSignInLink: host
                  ? async (userId) => {
                      try {
                        const made = await api.makeSignInLink(userId);
                        const link = signInUrl(server, made.code);
                        return { link, code: made.code, expiresAt: made.expires_at, copied: await copyText(link) };
                      } catch (error: unknown) {
                        if (error instanceof ApiError) return { problem: signInLinkProblem(error.status, error.message) };
                        return { problem: inWords(error, "Couldn't make a sign-in link.") };
                      }
                    }
                  : undefined,
                copyLink: (link) => copyText(link),
                now,
                // What was reported to the host (T-1605).
                reports: state.reports
                  ? {
                      open: state.reports,
                      personOf: (userId) => state.users.find((user) => user.id === userId) ?? removed?.find((user) => user.id === userId),
                      nameless: (userId) => nameless(userId, new Set(state.deletedUsers), "somebody"),
                      placeOf: (roomId) => {
                        const room = state.rooms.find((one) => one.id === roomId);
                        if (room) return placeWords(room);
                        // A board is said by its name, as the list says it (SPEC §4.21).
                        const board = state.boards.find((one) => one.id === roomId);
                        return board ? board.name : "a DM";
                      },
                      deleteMessage: (report) =>
                        report.message
                          ? said(
                              api.delete(`/messages/${encodeURIComponent(report.message.id)}`).then(() => closeReport(api, report.id)),
                              "Couldn't delete the message.",
                            )
                          : Promise.resolve(null),
                      close: (reportId) => said(closeReport(api, reportId), "Couldn't take the report off the list."),
                    }
                  : undefined,
              },
              server: {
                // The host's alone (#424): a co-host isn't who updates it.
                version: host
                  ? {
                      ...serverVersionLine(serverVersion, newest),
                      newest,
                      openNotes: (wanted) => openExternal(releaseNotesUrl(wanted)),
                      openGuide: () => openExternal(HOST_UPDATE_GUIDE_URL),
                    }
                  : undefined,
                // The server says this to its host alone (#582).
                health: info?.health ? { health: info.health, now, openGuide: () => openExternal(HOST_BACKUP_GUIDE_URL) } : undefined,
                name: serverName,
                accent: info?.accent_key ?? null,
                save: async (change) => {
                  try {
                    keepDetails(server, await api.updateServer({ name: change.name, accent_key: change.accent as ServerInfo["accent_key"], icon_key: null }));
                    // The list shows it now, not at its next hourly ask (#536).
                    void intend({ kind: "serverinfo", server }).catch(() => undefined);
                    return null;
                  } catch (error: unknown) {
                    return inWords(error, "Couldn't save the server.");
                  }
                },
              },
            }
          : undefined
      }
    />
  );

  /** What the list window said to something only it may do, in words. */
  async function askOwner(asking: Promise<Outcome>, fallback: string): Promise<string | null> {
    try {
      const outcome = await asking;
      return outcome.problem;
    } catch {
      return fallback;
    }
  }
}

/** Where this computer keeps its preferences, or none where storage is refused. */
function localStore(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}


