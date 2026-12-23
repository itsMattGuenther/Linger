import { getCurrentWindow, LogicalPosition, LogicalSize } from "@tauri-apps/api/window";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { type CSSProperties, type Dispatch, memo, type SetStateAction, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { watchArrivals } from "../../../lib/arrivals";
import { useNow } from "../../../lib/clock";
import {
  connect,
  disconnect,
  dismissKnock,
  type GatewayState,
  KNOCK_TTL_MS,
  MAX_KNOCK_CARDS,
  leaveVoice,
  loadBlocks,
  loadNotifyRules,
  noteDm,
  retryAllNow,
  saveStatus,
  serverState,
  flushReadMarkers,
  loadReadMarkers,
  setVoiceDeafened,
  setVoiceMuted,
  setVoiceVolume,
  takeOutOfVoice,
  canTakeOut,
  forgetVoiceOut,
  saveTimeZone,
  useGateway,
  useServers,
} from "../../../lib/gateway";
import { TALK_KEY_EVENT, watchTalkKey } from "../../../lib/ipc";
import { loadVoicePrefs } from "../../../lib/voice";
import { deviceTimeZone, zoneToMove } from "../../../lib/localTime";
import { isTalkButton, isTalkKey, talkKeyName } from "../../core/talkKey";
import { ANYWHERE, type TalkEdge } from "../../core/talkHold";
import { forgetNotifications, resetNotifications, setDmAlerts, setQuietServers, showNotice } from "../../../lib/notify";
import { forgetPreviews } from "../../../lib/previews";
import { type BlockedServer, type ServerSession, useSessions, type WaitingServer } from "../../../lib/session";
import { dropPresence, lastInput, onBack, setAway, setPresenceLive, setPresenceRoom, setPutAway, startPresence } from "../../../lib/watchPresence";
import {
  allPhonePush,
  change as changePush,
  keepRegistered,
  OPENED_EVENT,
  onPhonePush,
  phonePush,
  pushSupport,
  type PushTarget,
  roomChoice,
  tauriPhone,
  withRoom,
} from "../../../lib/push";
import type { MessageId } from "../../../generated/MessageId";
import type { RoomId } from "../../../generated/RoomId";
import type { ScreenQuality } from "../../../generated/ScreenQuality";
import { OWNER, PROTOCOL, tauriBus } from "../../core/bus";
import { isSearchKey, isSettingsKey } from "../../core/keys";
import { keepSame, type ListModel, listModel } from "../../core/list";
import { inOrder, loadServerPrefs, saveServerPrefs, type ServerPrefs } from "../../core/serverPrefs";
import { moveServer, seatsWords, serverHeader } from "../../core/servers";
import { keepAsking, type ListedInfo, withInfo } from "../../core/serverInfo";
import { talkingNow, voiceModel, voiceWhere } from "../../core/voice";
import { bankOf, forgetAway, rememberAway, startingBank, withAway, withLine } from "../../core/you";
import type { YouActions } from "./YouCard";
import { loadScale } from "../../core/appearance";
import { conversationIn } from "../../core/chat/conversation";
import { loadMode } from "../../core/conversations";
import { leaveDraft } from "../../core/handoff";
import { beside, folding, LIST_MIN, LIST_WIDTH, listWidth, loadSide, paneWidth, saveSide, type Side, unfolding, widestList } from "../../core/side";
import { pageScreen, screenAround } from "../../core/screen";
import { backTab, isTool, keepOnly, keyOf, loadTabs, NO_TABS, openTab, previewTab, pushTab, same, saveTabs, type SideTab, type Tabs } from "../../core/tabs";
import { holdForConversation, readShared, type Share, sharedDone, type ShareTarget, shareTargets, watchShares } from "../../core/shareInbox";
import { ShareSheet } from "./ShareSheet";
import { useShareSignIns, useShareWindowList } from "./useShareWindow";
import type { ShareStatus } from "../../core/shareWindow";
import { type SideHandle, type SideOpen, SidePane } from "../chat/SidePane";
import {
  type Accounts,
  type Intent,
  leftOut,
  type ListControls,
  SERVER_PREFS,
  type ServerPrefsMessage,
  type Sharing,
  SIGNED_IN,
  SIGNED_OUT,
  type SignedInMessage,
  type SignedOutMessage,
  shareAsOwner,
  type VoiceControlQuestion,
  type WindowOpener,
} from "../../core/share";
import { placeWords as roomWords } from "../../../lib/boards";
import { desktopOf, firstTimeInTray, loadCloseList, placeWords, trayNotice, type VoicePlace } from "../../core/closing";
import { cardSafety } from "../../core/safety";
import { BACKGROUND_GRACE_MS, onIPhone, onPhone, thisDevice, watchBackground, watchNetwork } from "../../core/phone";
import { appIconShell, memoryIconShell } from "../../core/appIcon";
import { type SettingsKey, settingsKeys } from "../../core/settings";
import { Settings, type SettingsAsked, type SettingsHolder } from "../settings/SettingsWindow";
import { useBackButton } from "../useBackButton";
import { listNotes, TROUBLE_GRACE_MS, troubleSince, UPDATE_EVERY_MS, updateNotes } from "../../core/notes";
import {
  appVersion,
  checkForUpdate,
  type ComeBack,
  HOST_UPDATE_GUIDE_URL,
  newerAppFor,
  newestVersion,
  onUpdateDownloaded,
  onUpdateStep,
  releaseNotesUrl,
  thisVersion,
  type UpdateCheck,
  updateNow,
} from "../../../lib/updates";
import { openExternal } from "../../../lib/external";
import { justUpdated, offered, putOff, putOffNow, releaseLine, restartWhileAway, UPDATE_SAID, type UpdateProgress, type UpdateSaid } from "../../core/updates";
import { ListNotes, type UpdateActions } from "./ListNotes";
import { UpdateGate } from "./UpdateGate";
import { AgeGate } from "./AgeGate";
import { knockOn } from "../../core/knock";
import { noteAfter, type NoteToKeep, readPasted, type SignInActions, signInActions } from "../../core/signin";
import { numbering, type Offered, watchOfferedLinks } from "../../core/offeredLink";
import { Button, Spinner, Splitter } from "../../kit";
import { KeepNote } from "../signin/KeepNote";
import { SignInView } from "../signin/SignInView";
import { WindowMessage } from "../WindowMessage";
import type { AwayNudge } from "./AwayNudge";
import { ListView } from "./ListView";
import type { RoomPush } from "./ServerBody";
import "./ListWindow.css";
import type { BlockedListing, ServerListing } from "./ServerSection";
import type { AwayEverywhere } from "./YouEverywhere";
import { type ArrivalCard, type KnockCard, KnockCards } from "./KnockCards";
import { loadDmAlerts } from "../../core/dmAlerts";
import { arrivalsBetween, CARD_EVERY_MS, cardsHushed, CHIME_EVERY_MS, due, loadArrivalCards, whereAll, type WhereAll } from "../../core/arrivals";
import { loadSoundPrefs, playSound } from "../../../lib/sound";
import type { InVoice } from "../chat/VoiceStrip";
import { VoiceDock, type VoiceDockProps } from "./VoiceDock";
import { offeredQualities } from "../../../lib/screen/presets";
import { hasWebCodecs, useBiggestHere, useSharesFromHere } from "../../../lib/screen/probe";
import { type ScreenShareState, useScreenShare, useShareStopped } from "../../../lib/screen/share";
import { shareSoundOn, useCapturesSound } from "../../../lib/screen/sound";
import { stopWatching } from "../../../lib/screen/watch";
import { previewOf } from "../screen/SharingBox";
import { myScreen, sharersIn, shareStoppedWords, watchersOf, watchingWords } from "../../core/screens";
import { hearBlackShares, startSharingHere, stopSharingEverywhere } from "../../core/screenStop";
import { ApiError, PublicApi, TransportError } from "../../../lib/api";
import type { User } from "../../../generated/User";

/**
 * The phone's home screen icon (#961), for Settings: the shell's in the app,
 * kept in memory on a test page in a browser. A computer has none.
 */
const PHONE_ICON = onPhone() ? (isTauri() ? appIconShell : memoryIconShell)(onIPhone() ? "iphone" : "android") : undefined;

/** The tabs beside the list and their order, on this computer (docs/design/architecture.md, "Remembering"). */
const TABS_KEY = "linger.next.tabs";

/**
 * The buddy list window: the owner (docs/design/architecture.md). It restores
 * the sign-ins, connects to each server, watches presence and draws the list:
 * one server's list, or a section per server with several (T-1809).
 */
export function ListWindow() {
  // An update kept for this start goes in first (#772): nothing signs in or
  // connects until it has, or couldn't. On a phone, a store that says the
  // person is under 13 closes it all again (#953).
  return (
    <AgeGate>
      <UpdateGate>
        <Owner />
      </UpdateGate>
    </AgeGate>
  );
}

/** The list window itself, once no update is waiting to go in. */
function Owner() {
  const sessions = useSessions();
  const { addServer } = sessions;
  // The iPhone's share window (#820): its own sign-ins, kept here, where
  // signing out of the last server is seen too.
  const shareStatus = useShareSignIns(isTauri() && onIPhone(), sessions);
  // Nothing signed in has answered yet, and the person would rather sign in
  // somewhere now than wait (T-907).
  const [signInAnyway, setSignInAnyway] = useState(false);
  // The note to keep after making an account (#1087), for the first sign-in
  // and for one more server. Nothing saves it: you're signed in either way.
  // It's handed over just before its server is kept and shown only while
  // that server is signed in to, so the list never shows before it, and
  // signing out takes it away.
  const [toKeep, setToKeep] = useState<NoteToKeep | null>(null);
  const signIn = useMemo(
    () =>
      signInActions(
        (baseUrl) => new PublicApi(baseUrl),
        (baseUrl, auth, note) => {
          setToKeep((held) => noteAfter(held, baseUrl, note));
          return addServer(baseUrl, auth);
        },
        thisVersion,
      ),
    [addServer],
  );

  // "Open in Linger" on an invite page (#607): the link the shell was handed
  // goes in a paste box, here when nothing is signed in, and in the sign-in
  // for another server when something is. It waits while the sign-ins are
  // still being restored, for the link that started Linger.
  const [arrived, setArrived] = useState<Offered | null>(null);
  const [prefill, setPrefill] = useState<Offered | null>(null);
  const [offer, setOffer] = useState<Offered | null>(null);
  useEffect(() => (isTauri() ? watchOfferedLinks(tauriBus(), takeOfferedLink, numbering(setArrived)) : undefined), []);
  // A share in a conversation's own window that went black (#722): only
  // this window may raise its notice.
  useEffect(hearBlackShares, []);
  const restoring = sessions.state.status === "restoring";
  const anySignedIn = sessions.state.status === "ready" && sessions.state.servers.length > 0;
  useEffect(() => {
    if (arrived === null || restoring) return;
    if (anySignedIn) setOffer(arrived);
    else {
      setPrefill(arrived);
      setSignInAnyway(true);
    }
    setArrived(null);
  }, [arrived, restoring, anySignedIn]);
  // Once signed in, a link already used doesn't come back after signing out.
  useEffect(() => {
    if (anySignedIn) setPrefill(null);
  }, [anySignedIn]);

  // Every window hears when a server is signed out of, however it happened
  // (Settings, a sign-in that ran out, all of them at once), so none goes on
  // working as you there, and when one is signed in to, so each can open it
  // (SIGNED_OUT and SIGNED_IN in core/share.ts).
  const signedIn = sessions.state.status === "ready" ? sessions.state.servers.map((session) => session.baseUrl) : null;
  const signedInKey = signedIn === null ? null : signedIn.join(" ");
  const wasSignedIn = useRef<string[] | null>(null);
  useEffect(() => {
    if (signedInKey === null) return;
    const now = signedInKey === "" ? [] : signedInKey.split(" ");
    const before = wasSignedIn.current;
    wasSignedIn.current = now;
    if (before === null || !isTauri()) return;
    const bus = tauriBus();
    for (const server of leftOut(before, now)) {
      const message: SignedOutMessage = { v: PROTOCOL, server };
      void bus.broadcast(SIGNED_OUT, message);
    }
    // And when one is signed in to, open windows take it up (SIGNED_IN).
    for (const server of leftOut(now, before)) {
      const message: SignedInMessage = { v: PROTOCOL, server };
      void bus.broadcast(SIGNED_IN, message);
    }
  }, [signedInKey]);

  if (sessions.state.status === "restoring") {
    return (
      <WindowMessage>
        <Spinner />
        <span>Signing you back in…</span>
      </WindowMessage>
    );
  }

  // A server that needs a newer app (#793) shows in the list, dimmed, with
  // the foot saying how to update, even when it's the only one: signing in
  // again wouldn't help.
  const blocked = sessions.state.blocked;
  if (sessions.state.servers.length === 0 && sessions.state.waiting.length > 0 && blocked.length === 0 && !signInAnyway) {
    return <NotReached waiting={sessions.state.waiting} onRetry={sessions.retry} onSignIn={() => setSignInAnyway(true)} />;
  }

  if (sessions.state.servers.length === 0 && blocked.length === 0) {
    // Signing in lives here until decision 16 says otherwise (parity SIGN-1).
    return (
      <SignInView
        key={prefill?.n ?? 0}
        actions={signIn}
        notice={sessions.notice}
        keyringNotice={sessions.keyringNotice}
        onClose={isTauri() && !onPhone() ? () => void getCurrentWindow().close() : undefined}
        offered={prefill?.link}
      />
    );
  }

  const accounts: Accounts = {
    reauthenticate: (server, auth) => sessions.addServer(server, auth),
    signOut: (server) => sessions.signOut(server),
  };
  return (
    <Servers
      signedIn={sessions.state.servers}
      shareStatus={shareStatus}
      waiting={sessions.state.waiting}
      blocked={blocked}
      onBlocked={sessions.block}
      onRetry={sessions.retry}
      accounts={accounts}
      keyringNotice={sessions.keyringNotice}
      offer={offer}
      offerTaken={setOffer}
      toKeep={toKeep !== null && signedIn?.includes(toKeep.server) ? toKeep : null}
      setToKeep={setToKeep}
    />
  );
}

/**
 * Saved servers, none of which has answered yet (T-907): the sign-ins are
 * kept and Linger keeps trying, so this is a wait, not a sign-in screen. The
 * list opens by itself when one answers.
 */
function NotReached({ waiting, onRetry, onSignIn }: { waiting: readonly WaitingServer[]; onRetry: (server: string) => void; onSignIn: () => void }) {
  const trying = waiting.some((one) => one.why === null);
  const names = waiting.map((one) => hostOf(one.baseUrl));
  const detail = waiting.flatMap((one) => (one.why === null ? [] : [one.why])).join(" ");
  return (
    <WindowMessage>
      <Spinner />
      <span title={detail || undefined}>Can't reach {names.join(" or ")} yet.</span>
      <span className="nx-window-hint">Your sign-in is kept, and Linger keeps trying.</span>
      <span className="nx-window-actions">
        <Button size="sm" disabled={trying} onClick={() => waiting.forEach((one) => onRetry(one.baseUrl))}>
          {trying ? "Trying…" : "Try now"}
        </Button>
        <Button size="sm" variant="quiet" onClick={onSignIn}>
          Sign in to another server
        </Button>
      </span>
    </WindowMessage>
  );
}

/**
 * One server's connection, owned by this window and closed when it goes: no
 * UI of its own. Owning it here is what keeps a StrictMode remount from
 * leaving a socket nobody follows.
 */
const ServerLink = memo(function ServerLink({
  session,
  onInfo,
  onBlocked,
  again,
  paused,
}: {
  session: ServerSession;
  onInfo: (server: string, info: ListedInfo) => void;
  /** The server needs a newer app than this one (#793), and the release it asks for. */
  onBlocked: (server: string, oldest: string) => void;
  /** Counts up when Settings has just saved this server's name or color: ask for them now. */
  again: number;
  paused: boolean;
}) {
  const { api, baseUrl } = session;
  const gateway = useGateway(baseUrl);
  const status = gateway.status.kind;
  const sessionId = gateway.sessionId;

  // Paused: the phone app a while in the background, so it shows offline,
  // or with no network. Opened again when it's back (SPEC §4.15, core/phone.ts).
  useEffect(() => {
    if (paused) return;
    void connect(api);
    return () => {
      forgetNotifications(baseUrl);
      forgetPreviews(baseUrl);
      dropPresence(baseUrl);
      void disconnect(baseUrl);
    };
  }, [api, baseUrl, paused]);

  // Read positions: on opening, and again with every fresh session, since one
  // that started over has missed what you read elsewhere meanwhile (#453).
  useEffect(() => {
    if (paused) return;
    void loadReadMarkers(api);
  }, [api, paused, sessionId]);

  // Opening starts the server's state afresh, so these come again with it.
  useEffect(() => {
    if (paused) return;
    void loadNotifyRules(api).catch(() => undefined);
    void loadBlocks(api).catch(() => undefined);
    // The host's reports come with the server's `ready` (lib/gateway.ts).
  }, [api, paused]);

  // Around, in no room: a conversation shown beside the list, or in a
  // window of its own, says where you are (core/showing.ts).
  useEffect(() => {
    setPresenceRoom(baseUrl, null);
  }, [baseUrl]);
  useEffect(() => {
    setPresenceLive(baseUrl, status === "ready");
  }, [baseUrl, status]);

  // A server updated while Linger runs can need a newer app than this one
  // (#793): asked each time the connection comes back, which is what a
  // server restarting after an update looks like, and each time a try to
  // connect fails, in case the break is in connecting, before it has ever
  // been up too: a server updated between signing in and connecting fails
  // every try (#797 review). Not on the first time it's up: signing in, or
  // back in at launch, has just asked (core/signin.ts, lib/session.ts).
  // `/health` needs no sign-in.
  const firstUp = useRef(true);
  useEffect(() => {
    if (status !== "ready" && status !== "waiting") return;
    if (status === "ready" && firstUp.current) {
      firstUp.current = false;
      return;
    }
    const abort = new AbortController();
    void newerAppFor(baseUrl, abort.signal).then((oldest) => {
      if (oldest !== null && !abort.signal.aborted) onBlocked(baseUrl, oldest);
    });
    return () => abort.abort();
  }, [baseUrl, status, onBlocked]);

  // Its name and color, which change about once ever: asked when the
  // connection comes up or comes back, then hourly while it stays up, and at
  // once when Settings has just saved them (core/serverInfo.ts, #536). A
  // heartbeat's "ready" leaves `up` as it was, so it asks nothing.
  const up = status === "ready";
  useEffect(() => {
    if (!up) return;
    return keepAsking((signal) => api.serverInfo(signal).then((info) => onInfo(baseUrl, info)));
  }, [api, baseUrl, up, again, onInfo]);

  return null;
});

function Servers({
  signedIn,
  waiting,
  blocked,
  onBlocked,
  onRetry,
  accounts,
  keyringNotice,
  offer,
  offerTaken,
  toKeep,
  setToKeep,
  shareStatus,
}: {
  signedIn: ServerSession[];
  /** Whether the iPhone's share window can send to each server (#820). */
  shareStatus: ReadonlyMap<string, ShareStatus>;
  waiting: readonly WaitingServer[];
  /** Servers that need a newer app than this one (#793): not connected to. */
  blocked: readonly BlockedServer[];
  onBlocked: (server: string, oldest: string) => void;
  onRetry: (server: string) => void;
  accounts: Accounts;
  keyringNotice: string | null;
  /** A link an invite page sent (#607), for the sign-in for another server. */
  offer: Offered | null;
  offerTaken: (none: null) => void;
  /** The note to keep after making an account (#1087): in the list's place until it's put down. */
  toKeep: NoteToKeep | null;
  setToKeep: Dispatch<SetStateAction<NoteToKeep | null>>;
}) {
  const states = useServers();
  // Who just arrived, for their Shimmer names' light (#532): the list is
  // the window that's always open, the phone's included.
  useEffect(() => watchArrivals(states), [states]);
  const now = useNow();
  const [prefs, setPrefs] = useState<ServerPrefs>(() => loadServerPrefs(localStore()));
  // The phone app, a while in the background (SPEC §4.15): its connections close.
  const [backgrounded, setBackgrounded] = useState(false);
  // Leaving the screen says idle at once (#830), so the phone's own
  // notifications start: PROTOCOL §5, "Using Linger".
  useEffect(
    () =>
      onPhone()
        ? watchBackground(
            document,
            BACKGROUND_GRACE_MS,
            (away) => {
              setBackgrounded(away);
              if (!away) setPutAway(false);
            },
            () => {
              setPutAway(false);
              void retryAllNow();
            },
            () => {
              flushReadMarkers();
              setPutAway(true);
            },
          )
        : undefined,
    [],
  );
  // A screen being watched stops then too (#360): nobody sees it, and it
  // went on costing the phone's data and saying it was watching.
  useEffect(() => {
    if (backgrounded) stopWatching();
  }, [backgrounded]);
  // And with no network: closed, and opened again the moment there is one.
  const [offline, setOffline] = useState(false);
  useEffect(() => (onPhone() ? watchNetwork(window, setOffline) : undefined), []);
  const ordered = useMemo(() => inOrder(signedIn, prefs.order), [signedIn, prefs.order]);
  const quiet = useMemo(() => new Set(prefs.quiet), [prefs.quiet]);
  // Each server's name and color. The same answer again keeps the same
  // object, so the list isn't drawn again for nothing (#536).
  const [infos, setInfos] = useState<Readonly<Record<string, ListedInfo>>>({});
  const onInfo = useCallback((server: string, info: ListedInfo) => setInfos((held) => withInfo(held, server, info)), []);
  // Settings saved a server's name or color: its link asks again (`again`).
  const [infoAsks, setInfoAsks] = useState<Readonly<Record<string, number>>>({});
  const several = ordered.length > 1;
  // Servers that need a newer app (#793), in your order, named as they said
  // this launch, or by address when they haven't (as a server not reached
  // yet is). With any, the list has sections: the dimmed one is a server too.
  const blockedHere = useMemo(() => inOrder(blocked, prefs.order), [blocked, prefs.order]);
  const sectioned = several || blockedHere.length > 0;

  const changePrefs = useCallback((next: ServerPrefs) => {
    setPrefs(next);
    saveServerPrefs(localStore(), next);
  }, []);
  // A server's Quiet and its place in your order, from its menu: the same
  // two for every section, so a section is drawn again only for its own
  // server's changes (#533).
  const prefsNow = useRef(prefs);
  prefsNow.current = prefs;
  const orderedNow = useRef(ordered);
  orderedNow.current = ordered;
  const onQuiet = useCallback(
    (server: string, on: boolean) => {
      const held = prefsNow.current;
      const others = held.quiet.filter((one) => one !== server);
      changePrefs({ ...held, quiet: on ? [...others, server] : others });
    },
    [changePrefs],
  );
  const onMove = useCallback(
    (server: string, by: -1 | 1) => changePrefs({ ...prefsNow.current, order: moveServer(orderedNow.current.map((one) => one.baseUrl), server, by) }),
    [changePrefs],
  );

  // Settings shows your servers' order and Quiet, whichever window changed them.
  useEffect(() => {
    if (!isTauri()) return;
    const message: ServerPrefsMessage = { v: PROTOCOL, prefs };
    void tauriBus().broadcast(SERVER_PREFS, message);
  }, [prefs]);

  // Adding a server (Settings → Servers, or Account & App with one): the
  // sign-in takes the list's place, and every server stays connected.
  const [adding, setAdding] = useState(false);
  // A server you're already on isn't signed in to again: that would restart
  // its connection, and your voice seat with it.
  const alreadyOn = useRef<(baseUrl: string) => string | null>(() => null);
  alreadyOn.current = (baseUrl) =>
    signedIn.some((session) => session.baseUrl === baseUrl) ? `You're already signed in to ${infos[baseUrl]?.name ?? hostOf(baseUrl)}.` : null;
  const addingActions = useMemo(() => addingWith(accounts, setAdding, alreadyOn, setToKeep), [accounts, setToKeep]);
  const listNow = useRef<ListControls>({ addServer: () => undefined, setPrefs: () => undefined });
  // Restart now or Update from Settings (#772), once the list below has said how.
  const updateAsked = useRef<(fromTray?: boolean) => void>(() => undefined);
  const updateWhere = useRef<() => void>(() => undefined);
  // Conversations beside the list (#337): the tabs, kept here so they
  // outlast folding, and whether the window is unfolded to show them.
  const [tabs, setTabs] = useState<Tabs<SideTab>>(() => loadTabs(stored(TABS_KEY)));
  const tabsNow = useRef(tabs);
  tabsNow.current = tabs;
  const [side, setSide] = useState<Side>(() => loadSide(localStore()));
  // The conversation the side unfolds on, for its first draw.
  const [first, setFirst] = useState<SideOpen | null>(null);
  // A brand new DM reaches the store as its own frame, after it was asked
  // for: until it's been seen, its tab waits for it rather than going.
  const unseen = useRef(new Set<string>());
  // The side while it's out, to hand it a conversation or read a draft.
  const handle = useRef<SideHandle | null>(null);
  // Conversations opened in the moment between the side being drawn and it
  // taking them (#355): handed over as soon as it does, message and all.
  const waitingOpens = useRef<SideOpen[]>([]);
  const bind = useCallback((held: SideHandle) => {
    handle.current = held;
    const queued = waitingOpens.current;
    waitingOpens.current = [];
    for (const opening of queued) held.open(opening);
    return () => {
      if (handle.current === held) handle.current = null;
    };
  }, []);
  listNow.current = {
    addServer: () => {
      setAdding(true);
      if (isTauri()) {
        const current = getCurrentWindow();
        void current
          .unminimize()
          .then(() => current.setFocus())
          .catch(() => undefined);
      }
    },
    setPrefs: changePrefs,
    serverInfo: (server) => setInfoAsks((held) => ({ ...held, [server]: (held[server] ?? 0) + 1 })),
    // Conversations open each in a window of its own now: every tab goes to
    // one, the showing one last so it lands on top, its draft with it.
    conversations: (mode) => {
      if (mode !== "windows") return;
      const { open, active } = tabsNow.current;
      const store = localStore();
      for (const tab of [...open.filter((held) => !same(held, active)), ...open.filter((held) => same(held, active))]) {
        if (isTool(tab)) {
          openToolWindow(tab.tool);
          continue;
        }
        const held = handle.current;
        if (store && held) leaveDraft(store, keyOf(tab), held.draftOf(keyOf(tab)), Date.now(), held.postOf(keyOf(tab)));
        sharing?.local({ kind: "popout", server: tab.server, roomId: tab.roomId });
      }
      setTabs(NO_TABS);
    },
    updateNow: () => updateAsked.current(),
    updateWhere: () => updateWhere.current(),
  };

  // A link from an invite page (#607) opens the sign-in for another server,
  // with the link in its box. Taken once; going back to the list drops it.
  const [addingFrom, setAddingFrom] = useState<Offered | null>(null);
  useEffect(() => {
    if (offer === null) return;
    setAddingFrom(offer);
    listNow.current.addServer();
    offerTaken(null);
  }, [offer, offerTaken]);
  useEffect(() => {
    if (!adding) setAddingFrom(null);
  }, [adding]);

  // The push-to-talk key the voice bar says to hold. Settings tells this
  // window the moment it's picked (the `voice.pushtotalk` intent, #231).
  const [talkKey, setTalkKey] = useState(() => loadVoicePrefs().pushToTalkKey);

  // One presence watcher for the window, for as long as it is open.
  useEffect(() => {
    const stop = startPresence();
    return () => {
      stop();
      resetNotifications();
    };
  }, []);

  // A quiet server makes no sound (lib/notify.ts); its knocks still get through.
  useEffect(() => setQuietServers(quiet), [quiet]);

  // DM alerts (#291): a banner for every DM and the taskbar pointing at
  // Linger, unless turned off in Settings. Read on every DM, from this
  // computer's storage, so a change in the Settings window counts at once.
  useEffect(() => {
    setDmAlerts(() => loadDmAlerts(localStore()));
    return () => setDmAlerts(null);
  }, []);

  // The owner's half of sharing these connections with the other windows
  // (docs/design/architecture.md): snapshots, lent tokens, intents. It reads
  // the signed-in servers when asked, so signing in or out needs no restart.
  const apisRef = useRef(new Map<string, ServerSession["api"]>());
  // The same map until the sign-ins change, so what's handed it isn't drawn again for nothing (#533).
  const apis = useMemo(() => new Map(signedIn.map((session) => [session.baseUrl, session.api])), [signedIn]);
  apisRef.current = apis;
  // The saved servers not reached yet, by address: Settings lists them, to
  // sign out of (#1040). The same array until the list changes.
  const waitingKey = waiting.map((one) => one.baseUrl).join(" ");
  const unreached = useMemo((): readonly string[] => (waitingKey === "" ? [] : waitingKey.split(" ")), [waitingKey]);
  const unreachedRef = useRef(unreached);
  unreachedRef.current = unreached;
  const unreachedHeard = useRef(new Set<(waiting: readonly string[]) => void>());
  useEffect(() => {
    sharing?.waitingChanged();
    for (const heard of unreachedHeard.current) heard(unreached);
  }, [unreached]);

  // Phone notifications (#830). Each server this phone hears from is told
  // again once its info has come, as the app starts: that carries a push
  // address Apple or Google changed, and a phone the server forgot.
  const pushKept = useRef(new Set<string>());
  useEffect(() => {
    if (!onPhone()) return;
    for (const [server, info] of Object.entries(infos)) {
      const api = apis.get(server);
      if (!api || pushKept.current.has(server) || pushSupport(info) === "unknown") continue;
      pushKept.current.add(server);
      void keepRegistered(api, server, info);
    }
  }, [infos, apis]);
  // A tapped notification opens its conversation, once the server it's from
  // is signed in. Asked as the app starts, for a tap that started it, and
  // whenever the phone says another was tapped. On a board, the post at the
  // reply opens in the board's tab once the server has said `ready`
  // (`useConversationPane`, #992).
  const tapped = useRef<PushTarget | null>(null);
  const openTapped = useCallback(() => {
    const target = tapped.current;
    if (!target || !apisRef.current.has(target.server)) return;
    tapped.current = null;
    if (target.room !== null) openChat(target.server, target.room, target.message ?? undefined);
  }, []);
  useEffect(() => {
    if (!onPhone() || !isTauri()) return;
    const take = () => {
      void tauriPhone
        .opened()
        .then((target) => {
          if (target) tapped.current = target;
          openTapped();
        })
        .catch(() => undefined);
    };
    take();
    window.addEventListener(OPENED_EVENT, take);
    return () => window.removeEventListener(OPENED_EVENT, take);
  }, [openTapped]);
  useEffect(openTapped, [apis, openTapped]);
  // "Show my local time" follows this computer's clock (#604, SPEC §4.6):
  // on a server where it's on and the zone the server holds isn't this
  // computer's (travel, or another computer last), it's moved here.
  const movedZone = useRef(new Map<string, string>());
  useEffect(() => {
    const here = deviceTimeZone();
    for (const [server, api] of apis) {
      const zone = zoneToMove(states[server]?.me?.time_zone, here, movedZone.current.get(server));
      if (zone === null) continue;
      movedZone.current.set(server, zone);
      void saveTimeZone(api, zone).catch(() => undefined);
    }
  }, [apis, states]);
  const accountsRef = useRef(accounts);
  accountsRef.current = accounts;
  useEffect(() => {
    if (!isTauri()) return;
    const accountsNow: Accounts = {
      reauthenticate: (server, auth) => accountsRef.current.reauthenticate(server, auth),
      signOut: (server) => accountsRef.current.signOut(server),
    };
    let held: Sharing | null = null;
    let gone = false;
    const list: ListControls = {
      addServer: () => listNow.current.addServer(),
      setPrefs: (next) => listNow.current.setPrefs(next),
      serverInfo: (server) => listNow.current.serverInfo?.(server),
      conversations: (mode) => listNow.current.conversations?.(mode),
      closeToTray: (on) => closeToTray(on),
      talkKey: (code) => setTalkKey(code),
      updateNow: () => listNow.current.updateNow?.(),
      updateWhere: () => listNow.current.updateWhere?.(),
    };
    // What closing the list does, as kept on this computer (core/closing.ts).
    closeToTray(loadCloseList(localStore()) === "tray");
    void shareAsOwner(tauriBus(), () => apisRef.current, { opener: shell, store: localStore(), accounts: accountsNow, list, waiting: () => unreachedRef.current }).then((started) => {
      if (gone) started.stop();
      else held = sharing = started;
    });
    return () => {
      gone = true;
      held?.stop();
      if (sharing === held) sharing = null;
    };
  }, []);

  // A server signed back into starts its presence afresh (ServerLink):
  // sharing puts you back in the room you're in.
  useEffect(() => {
    sharing?.signInsChanged();
  }, [signedIn]);

  // ------------------------------------------------------------------
  // Beside the list (#337).

  const unfolded = side.unfolded && tabs.open.length > 0;
  const unfoldedNow = useRef(unfolded);
  unfoldedNow.current = unfolded;
  const [width, setWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const measure = () => setWidth(window.innerWidth);
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);
  // Side by side, the list at its width or squeezed to leave the
  // conversations their room; too narrow for both, the conversation has it.
  const shown = beside(width, side.list);
  const layout = shown.layout;

  // Folding keeps how wide the conversations were, and unfolding how wide
  // the list was, so each comes back the size it was left.
  const widenList = useCallback((list: number) => setSide((held) => ({ ...held, list })), []);
  const fold = useCallback(() => {
    setFirst(null);
    setSide((held) => {
      if (!held.unfolded) return held;
      const now = beside(window.innerWidth, held.list);
      return { ...held, unfolded: false, pane: now.layout === "beside" ? paneWidth(window.innerWidth - now.list) : held.pane };
    });
  }, []);
  const unfold = useCallback((opening: SideOpen | null) => {
    setFirst(opening);
    setSide((held) => (held.unfolded ? held : { ...held, unfolded: true, list: listWidth(window.innerWidth) }));
  }, []);
  const unfoldAgain = useCallback(() => unfold(null), [unfold]);
  // The last tab closed: back to the list.
  useEffect(() => {
    if (side.unfolded && tabs.open.length === 0) fold();
  }, [side.unfolded, tabs.open.length, fold]);
  useEffect(() => saveSide(localStore(), side), [side]);
  useEffect(() => {
    try {
      window.localStorage.setItem(TABS_KEY, saveTabs(tabs));
    } catch {
      // Storage refused: the tabs just won't come back after a restart.
    }
  }, [tabs]);

  // A conversation that's gone (a room archived, a DM you were taken out
  // of, a server signed out of) loses its tab, once its server has said
  // what exists. One still on its way keeps its tab until it has been seen.
  useEffect(() => {
    const servers = new Set(signedIn.map((session) => session.baseUrl));
    const exists = (tab: SideTab) => {
      // Media and Search look through every server, as long as there's one.
      if (isTool(tab)) return servers.size > 0;
      if (!servers.has(tab.server)) return false;
      const state = states[tab.server];
      if (state === undefined || state.me === null) return true;
      if (conversationIn(state, tab.roomId) === null) return unseen.current.has(keyOf(tab));
      unseen.current.delete(keyOf(tab));
      return true;
    };
    // Asked of React only when a tab goes. Asked after every change on
    // every server, the list was drawn again after each one for nothing,
    // and thirty servers starting at once kept React from ever finishing
    // ("too many updates", #512).
    if (keepOnly(tabsNow.current, exists) !== tabsNow.current) setTabs((held) => keepOnly(held, exists));
  }, [states, signedIn]);

  // The window grows to show the conversations and shrinks back to the
  // list, where the desktop lets an app size its windows. Not on the first
  // draw: the window opens the size it was left.
  const sized = useRef<boolean | null>(null);
  useEffect(() => {
    const was = sized.current;
    sized.current = unfolded;
    if (was === null || was === unfolded || !isTauri()) return;
    void (unfolded ? growBeside(side) : shrinkToList(side));
  }, [unfolded]);

  // Show a conversation beside the list: its tab, the side unfolded, and
  // the list window brought forward if it was behind or in the tray.
  const openBeside = useRef<(server: string, roomId: RoomId, messageId?: MessageId, preview?: boolean, watch?: string) => void>(() => undefined);
  openBeside.current = (server, roomId, messageId, preview = false, watch) => {
    if (!apisRef.current.has(server)) return;
    const tab = { server, roomId };
    if (conversationIn(serverState(server), roomId) === null) unseen.current.add(keyOf(tab));
    const opening = { tab, message: messageId ?? null, preview, watch: watch ?? null };
    if (handle.current) handle.current.open(opening);
    else if (unfoldedNow.current) waitingOpens.current.push(opening);
    else {
      // On the phone the list is home: anything left from before is gone,
      // and this is the first screen over it.
      setTabs((held) => (onPhone() ? pushTab(NO_TABS, tab) : preview ? previewTab(held, tab) : openTab(held, tab)));
      unfold(opening);
    }
    bringForward();
  };
  // Media or Search beside the list (#337): its tab, and Search's box ready
  // for typing whenever it's asked for again (Ctrl+K).
  const [searchAsk, setSearchAsk] = useState(1);
  const openToolBeside = useRef<(which: "media" | "search") => void>(() => undefined);
  openToolBeside.current = (which) => {
    if (apisRef.current.size === 0) return;
    const tab: SideTab = { tool: which };
    const over = unfoldedNow.current;
    setTabs((held) => (onPhone() ? pushTab(over ? held : NO_TABS, tab) : openTab(held, tab)));
    if (which === "search") setSearchAsk((count) => count + 1);
    if (!unfoldedNow.current) unfold(null);
    bringForward();
  };
  useEffect(() => {
    showBeside = (server, roomId, messageId, preview, watch) => openBeside.current(server, roomId, messageId, preview, watch);
    showToolBeside = (which) => openToolBeside.current(which);
    return () => {
      showBeside = null;
      showToolBeside = null;
    };
  }, []);
  // What the side asks of the owner it's in: the same as any window, without the trip.
  const intendHere = useCallback(async (intent: Intent) => {
    sharing?.local(intent);
  }, []);
  // Join again from the line saying voice ended while the window was gone (#851).
  const joinVoiceAgain = useCallback((server: string, roomId: string) => void intendHere({ kind: "voice.join", server, roomId }), [intendHere]);

  // Settings on the phone: drawn over the list, in the phone's one window
  // (SPEC §4.15). On a computer it's a window of its own (`shell.settings`).
  const [phoneSettings, setPhoneSettings] = useState<{ section?: SettingsKey; server?: string } | null>(null);
  const phoneSettingsOpen = useRef(false);
  phoneSettingsOpen.current = phoneSettings !== null;
  // On the phone, Back takes the top screen off: a conversation, Media or
  // Search, and the last one off is the list again (SPEC §4.15). A post on
  // a board goes back to the board's posts first (#992). Settings, drawn
  // over everything, handles its own. An iPhone's swipe back slides the top
  // screen off with the finger (#697).
  const goBack = useCallback(() => {
    if (handle.current?.back()) return;
    setTabs((held) => backTab(held));
  }, []);
  const app = useRef<HTMLDivElement | null>(null);
  useBackButton(unfolded && phoneSettings === null, goBack, { slide: () => app.current?.querySelector<HTMLElement>(":scope > .nx-side") ?? null });
  // Back from the note to keep (#1087) is on to the list, as its button is.
  const putDownNote = useCallback(() => setToKeep(null), [setToKeep]);
  useBackButton(toKeep !== null && !unfolded && phoneSettings === null, putDownNote);
  const sectionAsked = useRef(new Set<(asked: SettingsAsked) => void>());
  useEffect(() => {
    if (!onPhone()) return;
    showSettingsHere = (section, server) => {
      if (phoneSettingsOpen.current) for (const heard of sectionAsked.current) heard({ section: section ?? null, server: server ?? null });
      else setPhoneSettings({ section: settingsKeys(EVERY_SECTION).find((key) => key === section), server });
    };
    return () => {
      showSettingsHere = null;
    };
  }, []);
  // Signing in or out while it's open: it shows what's left.
  const signedInNow = useRef(new Set<(server: string) => void>());
  const signedOutNow = useRef(new Set<(server: string) => void>());
  const wereSignedIn = useRef<readonly string[]>([]);
  useEffect(() => {
    const now = signedIn.map((session) => session.baseUrl);
    const was = wereSignedIn.current;
    wereSignedIn.current = now;
    for (const server of was) if (!now.includes(server)) for (const heard of signedOutNow.current) heard(server);
    for (const server of now) if (!was.includes(server)) for (const heard of signedInNow.current) heard(server);
  }, [signedIn]);
  const phoneHolder = useMemo(
    (): SettingsHolder => ({
      following: {
        // Read when asked: the sign-ins this window holds now.
        get apis() {
          return apisRef.current;
        },
        intend: intendHere,
        onSignedOut: (heard) => {
          signedOutNow.current.add(heard);
          return () => void signedOutNow.current.delete(heard);
        },
        onSignedIn: (heard) => {
          signedInNow.current.add(heard);
          return () => void signedInNow.current.delete(heard);
        },
        get waiting() {
          return unreachedRef.current;
        },
        onWaiting: (heard) => {
          unreachedHeard.current.add(heard);
          return () => void unreachedHeard.current.delete(heard);
        },
        stop: () => undefined,
      },
      notify: (question) => sharing?.localNotify(question) ?? Promise.resolve({ problem: "Linger is still starting. Try again in a moment." }),
      password: (question) => sharing?.localPassword(question) ?? Promise.resolve({ problem: "Linger is still starting. Try again in a moment." }),
      letIn: (question) => sharing?.localLetIn(question) ?? Promise.resolve({ problem: "Linger is still starting. Try again in a moment." }),
      onSection: (heard) => {
        sectionAsked.current.add(heard);
        return () => void sectionAsked.current.delete(heard);
      },
      // Your servers' order and Quiet change only in Settings while it covers the list.
      onServerPrefs: () => () => undefined,
      close: () => setPhoneSettings(null),
      closable: true,
      section: phoneSettings?.section,
      server: phoneSettings?.server,
      phone: true,
      appIcon: PHONE_ICON,
    }),
    [intendHere, phoneSettings?.section, phoneSettings?.server],
  );

  // Ctrl+, opens Settings from the list too, and Ctrl+K Search.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isSearchKey(event)) {
        event.preventDefault();
        shell.tool("search");
        return;
      }
      if (!isSettingsKey(event)) return;
      event.preventDefault();
      shell.settings();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Your voice seat, on whichever server has it: one at a time (SPEC §4.14).
  const voiceServer = ordered.find((session) => states[session.baseUrl]?.myVoice)?.baseUrl ?? null;
  const voiceState = voiceServer === null ? undefined : states[voiceServer];
  const pushToTalk = voiceState?.myVoice?.pushToTalk ?? false;
  // A voice line's Mute, Deafen and Leave beside the list act here, as the voice bar's do.
  const voiceServerNow = useRef(voiceServer);
  voiceServerNow.current = voiceServer;
  const voiceControl = useCallback((press: VoiceControlQuestion) => {
    const server = voiceServerNow.current;
    if (server === null) return;
    if (press.control === "leave") void leaveVoice(server).catch(() => undefined);
    else if (press.control === "mute") void setVoiceMuted(server, press.on).catch(() => undefined);
    else void setVoiceDeafened(server, press.on).catch(() => undefined);
  }, []);

  // Push-to-talk while the list has focus. A chat window reports its own
  // key presses (core/share.ts, "voice.talk"), and the desktop shell the key
  // heard with any app in front (below, #500); sharing counts a press heard
  // more than once once (core/talkHold.ts).
  useEffect(() => {
    if (!pushToTalk || voiceServer === null) return;
    const talk = (edge: TalkEdge) => sharing?.talk(OWNER, edge);
    // The chosen key (decision 6), read as it's pressed: Settings may have
    // just changed it, in another window.
    const key = () => loadVoicePrefs().pushToTalkKey;
    const down = (event: KeyboardEvent) => {
      if (isTalkKey(event, key()) && !event.repeat) talk("down");
    };
    const up = (event: KeyboardEvent) => {
      if (isTalkKey(event, key())) talk("up");
    };
    // A mouse button as the talk key does only that here: no paste, no going back.
    const press = (event: MouseEvent) => {
      if (!isTalkButton(event, key())) return;
      event.preventDefault();
      talk("down");
    };
    const lift = (event: MouseEvent) => {
      if (!isTalkButton(event, key())) return;
      event.preventDefault();
      talk("up");
    };
    // Losing focus lets go of this window's press only: with another app in
    // front, the shell may still hear the key held.
    const away = () => talk("away");
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("mousedown", press);
    window.addEventListener("mouseup", lift);
    window.addEventListener("blur", away);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("mousedown", press);
      window.removeEventListener("mouseup", lift);
      window.removeEventListener("blur", away);
      away();
    };
  }, [voiceServer, pushToTalk]);

  // The talk key with any app in front, a game say (#500, SPEC §4.14): the
  // shell watches for the one key only while you're in voice with
  // push-to-talk on, and stops when either ends or this window goes.
  useEffect(() => {
    void watchTalkKey(pushToTalk && voiceServer !== null ? talkKey : null).catch(() => undefined);
  }, [pushToTalk, voiceServer, talkKey]);
  useEffect(() => () => void watchTalkKey(null).catch(() => undefined), []);
  // What it hears comes here, as the tray menu's Mute does.
  useEffect(() => {
    if (!isTauri()) return;
    let stop: (() => void) | null = null;
    let gone = false;
    void tauriBus()
      .listen<unknown>(TALK_KEY_EVENT, (edge) => {
        if (edge === "down" || edge === "up") sharing?.talk(ANYWHERE, edge);
      })
      .then((unlisten) => {
        if (gone) unlisten();
        else stop = unlisten;
      });
    return () => {
      gone = true;
      stop?.();
    };
  }, []);

  // The tray menu's Mute and Leave (decision 5): the only ones in reach while
  // the list is hidden in the tray. The shell greys them out out of voice.
  const trayMuted = voiceState?.myVoice?.muted ?? false;
  // Your share, if this window makes one (#360): its small copy for the voice bar.
  const shareHere = useScreenShare();
  const shareStopped = useShareStopped();
  // The tray's Stop sharing (#360): on while you share, from any window.
  const canShare = useSharesFromHere(voiceServer !== null && infos[voiceServer]?.screens === true && !onPhone());
  // The computer's sound with a share (#736): this app captures it, and the server passes it on.
  const soundOffered = useCapturesSound(voiceServer !== null && infos[voiceServer]?.screens === true && infos[voiceServer]?.screen_sound === true && !onPhone());
  const serverQuality = voiceServer !== null ? (infos[voiceServer]?.screen_quality ?? null) : null;
  const biggest = useBiggestHere(canShare && (serverQuality === "best" || serverQuality === "original"));
  const traySharing = (voiceState ? (myScreen(voiceState)?.sharing ?? false) : false) || (shareHere !== null && shareHere.server === voiceServer);
  const trayVoice = useRef<(action: string) => void>(() => undefined);
  trayVoice.current = (action) => {
    // The tray's Restart to update Linger (#772): greyed out in voice.
    if (action === "update") {
      updateAsked.current(true);
      return;
    }
    if (voiceServer === null) return;
    if (action === "mute") void setVoiceMuted(voiceServer, !trayMuted).catch(() => undefined);
    if (action === "leave") void leaveVoice(voiceServer).catch(() => undefined);
  };
  useEffect(() => {
    if (!isTauri()) return;
    let stop: (() => void) | null = null;
    let gone = false;
    void tauriBus()
      .listen<string>("next:tray", (action) => trayVoice.current(action))
      .then((unlisten) => {
        if (gone) unlisten();
        else stop = unlisten;
      });
    return () => {
      gone = true;
      stop?.();
    };
  }, []);

  // A desktop banner clicked (decision 20): the shell hands back where it
  // leads (lib/notify.ts), and the conversation opens there, at the message.
  // Only for a server still signed in.
  useEffect(() => {
    if (!isTauri()) return;
    let stop: (() => void) | null = null;
    let gone = false;
    void tauriBus()
      .listen<unknown>("next:banner", (payload) => {
        const target = bannerTarget(payload);
        if (target && apisRef.current.has(target.server)) openChat(target.server, target.room, target.message);
      })
      .then((unlisten) => {
        if (gone) unlisten();
        else stop = unlisten;
      });
    return () => {
      gone = true;
      stop?.();
    };
  }, []);

  const voice = useMemo(() => {
    if (!voiceState || voiceServer === null) return undefined;
    const screensOn = infos[voiceServer]?.screens === true && !onPhone() && canShare;
    // Watch is offered wherever this device plays screens, a phone too (#746).
    const watchOn = infos[voiceServer]?.screens === true && hasWebCodecs();
    const dock = voiceDock(
      voiceState,
      talkingNow(voiceState),
      voiceServer,
      talkKey,
      screensOn
        ? {
            api: apisRef.current.get(voiceServer) ?? null,
            share: shareHere,
            stopped: shareStopped?.server === voiceServer ? shareStoppedWords(shareStopped.why) : null,
            sound: soundOffered,
            qualities: offeredQualities(serverQuality, biggest),
            newer: serverQuality !== null,
          }
        : null,
      watchOn,
    );
    if (!dock || !several) return dock;
    const info = infos[voiceServer];
    const inVoice = voiceState.myVoice ? (voiceState.voice[voiceState.myVoice.roomId]?.length ?? 0) : 0;
    return { ...dock, server: { name: info?.name ?? hostOf(voiceServer), accent: info?.accent_key ?? null, seats: seatsWords(inVoice) } };
  }, [voiceState, voiceServer, several, infos, talkKey, shareHere, shareStopped, canShare, soundOffered, serverQuality, biggest]);

  // On the phone a conversation, Media or Search covers the list and its
  // voice bar, so your voice comes with them, as a line under the title (#429).
  const inVoice = useMemo<InVoice | undefined>(
    () =>
      onPhone() && voice
        ? {
            where: voice.where,
            talking: voice.people.some((person) => person.speaking),
            muted: voice.muted,
            deafened: voice.deafened,
            onGo: voice.onGoToRoom,
            onMute: voice.onMute,
            onDeafen: voice.onDeafen,
            onLeave: voice.onLeave,
          }
        : undefined,
    [voice],
  );

  // The list gone to the tray (#400): the first time ever on this computer,
  // a notification says where Linger went, and that you're still in voice.
  const voicePlace = useRef<VoicePlace | null>(null);
  const myVoice = voiceState?.myVoice ?? null;
  voicePlace.current = voice && myVoice ? { where: voice.where, room: !voiceState?.dms.some((dm) => dm.id === myVoice.roomId) } : null;

  // Linger updates itself (#772). The shell finds, downloads and installs
  // (src-tauri/src/updates.rs); the list says so at its foot and in the tray,
  // and decides when: never in voice or while sharing a screen.
  const [update, setUpdate] = useState<UpdateCheck | null>(null);
  const lookForUpdate = useCallback(() => {
    void checkForUpdate()
      .then(setUpdate)
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    // A phone app is updated by its store (SPEC §4.15).
    if (!isTauri() || onPhone()) return;
    lookForUpdate();
    const timer = window.setInterval(lookForUpdate, UPDATE_EVERY_MS);
    // A download finished in the background: asked again, it's ready.
    const stop = onUpdateDownloaded(lookForUpdate);
    return () => {
      window.clearInterval(timer);
      stop();
    };
  }, [lookForUpdate]);
  // The version just installed, said once at the foot, with what's in it.
  const [updated, setUpdated] = useState<{ version: string; line: string | null } | null>(null);
  useEffect(() => {
    if (!isTauri() || onPhone()) return;
    void appVersion()
      .then((running) => {
        const version = running === null ? null : justUpdated(localStore(), running);
        if (version !== null) setUpdated({ version, line: releaseLine(version) });
      })
      .catch(() => undefined);
  }, []);
  // An "is out" line put off until tomorrow: drawn again without it.
  const [, putOffDrawn] = useState(0);
  const [updateProblem, setUpdateProblem] = useState<string | null>(null);
  const [updating, setUpdating] = useState(false);
  const notNow = voiceServer !== null ? "Not while you're in voice." : traySharing ? "Not while you're sharing your screen." : null;
  const notNowHeld = useRef(notNow);
  notNowHeld.current = notNow;
  // The shell can find you in voice a moment before this window does: that's
  // the one it means when there's neither here.
  const whyNotHeld = useRef<"voice" | "sharing">("voice");
  whyNotHeld.current = voiceServer === null && traySharing ? "sharing" : "voice";
  const sharingHeld = useRef(traySharing);
  sharingHeld.current = traySharing;
  /** An update is being fetched or installed, pressed for or not. */
  const running = useRef(false);
  // A press on Restart now or Update that isn't over yet (#1097), from the
  // foot, Settings or the tray. Kept until Linger closes or says why it
  // didn't happen: through voice (Settings can't see voice, #772), and through
  // a restart nobody pressed for that was already under way. `comeBack`: how
  // the list was when it was pressed in the tray, before it came up.
  const pressed = useRef<{ fromTray: boolean; comeBack: ComeBack | null } | null>(null);
  // Where it is, at the foot and in Settings alike, whichever was pressed.
  const [updateStep, setUpdateStep] = useState<UpdateProgress | null>(null);
  const updateStepNow = useRef(updateStep);
  const stepTo = useCallback((step: UpdateProgress | null, problem: string | null = null) => {
    updateStepNow.current = step;
    setUpdateStep(step);
    tellUpdate({ v: PROTOCOL, step, problem });
  }, []);
  /** The press is over: the update didn't happen, for this reason, or there was nothing to install. */
  const pressOver = useCallback(
    (problem: string | null) => {
      const fromTray = pressed.current?.fromTray === true;
      pressed.current = null;
      setUpdateProblem(problem);
      stepTo(null, problem);
      // Pressed in the tray, and the list closed again since: nowhere else
      // says why.
      if (problem === null || !fromTray) return;
      void shownNow().then((shown) => {
        if (!shown) bringForward();
      });
    },
    [stepTo],
  );
  useEffect(() => {
    if (!isTauri() || onPhone()) return;
    return onUpdateStep((step) => {
      // Shown only while one somebody pressed for is on its way: a download
      // in the background says how far it is too, and so might one whose
      // failure has been said already.
      if (pressed.current !== null && running.current) stepTo(step);
    });
  }, [stepTo]);
  const restartToUpdate = useCallback(
    (comeBack: ComeBack, automatic = false) => {
      if (running.current) return;
      running.current = true;
      setUpdating(true);
      setUpdateProblem(null);
      const failed = (reason: string) => {
        if (pressed.current === null) setUpdateProblem(reason);
        // Pressed during a restart nobody pressed for: it gets a try of its
        // own, below, which isn't held to the release's day.
        else if (!automatic) pressOver(reason);
      };
      // On success this never returns: the new Linger takes over.
      void updateNow(comeBack, automatic)
        .then((outcome) => {
          switch (outcome.kind) {
            case "failed":
              failed(outcome.reason);
              return;
            case "busy":
              // The shell's last check found you in voice: once you've left.
              if (pressed.current !== null) stepTo({ kind: "waiting", why: whyNotHeld.current });
              return;
            case "nothing":
              lookForUpdate();
              if (!automatic) pressOver(null);
              return;
            case "unconfigured":
            case "managed":
              failed("this copy of Linger doesn't update itself.");
              return;
          }
        })
        .catch((error: unknown) => failed(error instanceof Error ? error.message : String(error)))
        .finally(() => {
          running.current = false;
          setUpdating(false);
        });
    },
    [lookForUpdate, pressOver, stepTo],
  );
  /** Get on with the press, or wait until you're out of voice. */
  const goOn = useCallback(() => {
    const press = pressed.current;
    if (press === null || running.current) return;
    if (notNowHeld.current !== null) {
      stepTo({ kind: "waiting", why: whyNotHeld.current });
      return;
    }
    stepTo({ kind: "starting" });
    // With the list hidden, it comes back hidden.
    void shownNow().then((shown) => restartToUpdate(press.comeBack ?? (shown ? "shown" : "tray")));
  }, [restartToUpdate, stepTo]);
  updateAsked.current = (fromTray = false) => {
    if (pressed.current !== null) {
      // Pressed again, maybe in another window: that one hears where it is.
      stepTo(updateStepNow.current);
      if (fromTray) bringForward();
      return;
    }
    const press = { fromTray, comeBack: null as ComeBack | null };
    pressed.current = press;
    // The press is answered at once, whatever else is going on.
    stepTo({ kind: "starting" });
    // Settings can know of a release this window hasn't heard of yet.
    if (update?.kind !== "newer") lookForUpdate();
    if (!fromTray) {
      goOn();
      return;
    }
    // The tray's menu closes as it's pressed and can't say how far it is, so
    // the list comes up to. Hidden before, it's hidden again in the new version.
    void shownNow().then((shown) => {
      if (!shown) press.comeBack = "tray";
      bringForward();
      goOn();
    });
  };
  updateWhere.current = () => {
    if (updateStep !== null || updateProblem !== null) tellUpdate({ v: PROTOCOL, step: updateStep, problem: updateProblem });
  };
  // Looked at again when voice starts or ends, and when an install comes
  // back: a "busy" answer can arrive after you've already left (#794 review),
  // and any answer after you've joined.
  useEffect(() => {
    if (!updating) goOn();
  }, [notNow, updating, goOn]);
  // Why one release didn't install says nothing about the next one.
  const newerVersion = update?.kind === "newer" ? update.version : null;
  const versionHeld = useRef(newerVersion);
  useEffect(() => {
    if (newerVersion === null) return;
    if (versionHeld.current !== null && versionHeld.current !== newerVersion) setUpdateProblem(null);
    versionHeld.current = newerVersion;
  }, [newerVersion]);
  // Nobody has used Linger for half an hour, and nobody's in voice or
  // sharing: it restarts by itself to install a waiting update, coming back
  // as it was without taking the focus (#772). Counted from this start at
  // the earliest, and tried at most once an hour if it doesn't work.
  const startedAt = useRef(Date.now());
  const triedAt = useRef(0);
  useEffect(() => {
    if (update?.kind !== "newer" || !update.silent || !update.downloaded) return;
    const look = () => {
      const now = Date.now();
      if (now - triedAt.current < 60 * 60 * 1000) return;
      const moment = { check: update, now, lastInputAt: Math.max(lastInput(), startedAt.current), inVoice: notNowHeld.current !== null, sharing: sharingHeld.current };
      if (!restartWhileAway(moment)) return;
      triedAt.current = now;
      void shownNow().then((shown) => restartToUpdate(shown ? "behind" : "tray", true));
    };
    const timer = window.setInterval(look, 60 * 1000);
    return () => window.clearInterval(timer);
  }, [update, restartToUpdate]);
  const updateActions = useMemo<UpdateActions>(
    () => ({
      update: () => updateAsked.current(),
      whatsNew: (version) => openExternal(releaseNotesUrl(version)),
      putOff: (version) => {
        putOff(localStore(), version, Date.now());
        setUpdateProblem(null);
        putOffDrawn((n) => n + 1);
      },
      closeUpdated: () => setUpdated(null),
      notNow,
      busy: updating,
    }),
    [notNow, updating],
  );
  // The tray's item while an update waits (#772): Restart to update, or
  // Update for a copy that needs a password, greyed out in voice by the
  // shell. None for a copy the system updates: there's nothing to press.
  // Like the foot's line, once the release is a day old (`offered`).
  const trayUpdate = update?.kind === "newer" && offered(update, Date.now()) ? update : null;
  const trayUpdateText = trayUpdate ? (trayUpdate.silent ? "Restart to update Linger" : "Update Linger") : null;
  const trayUpdateTip = trayUpdate ? `${trayUpdate.version} ${trayUpdate.silent ? "is ready" : "is out"}` : null;

  // Which release each server you host runs, and the newest there is (#772):
  // apps update themselves now and servers only when their host runs
  // ./update.sh, so a host whose server is behind hears it at the foot.
  // /health needs no sign-in; only the host's own servers are asked (their
  // `health` is the host's alone, #582). Asked again whenever one connects
  // again, which is what a server restarting after an update looks like.
  const hostedNow = ordered.filter((session) => infos[session.baseUrl]?.health).map((session) => `${session.baseUrl} ${states[session.baseUrl]?.status.kind === "ready" ? "up" : "down"}`);
  const hostedKey = hostedNow.join("\n");
  const [runs, setRuns] = useState<Record<string, string>>({});
  const [newest, setNewest] = useState<string | null>(null);
  useEffect(() => {
    if (!isTauri() || onPhone() || hostedKey === "") return;
    const servers = hostedKey
      .split("\n")
      .filter((line) => line.endsWith(" up"))
      .map((line) => line.slice(0, -" up".length));
    const abort = new AbortController();
    const look = () => {
      void newestVersion()
        .then(setNewest)
        .catch(() => undefined);
      for (const server of servers) {
        new PublicApi(server).healthReport(abort.signal).then(
          (report) => setRuns((held) => (held[server] === report.version ? held : { ...held, [server]: report.version })),
          () => undefined,
        );
      }
    };
    look();
    const timer = window.setInterval(look, UPDATE_EVERY_MS);
    return () => {
      abort.abort();
      window.clearInterval(timer);
    };
  }, [hostedKey]);

  // The tray says where voice is (decision 5, #601): its Mute and Leave are
  // enabled only in voice, and its icon and tooltip show whether you're in
  // voice and your microphone is live, so a hidden list can't leave it open
  // unnoticed. Leaving, being taken out and dropping out all end here as
  // out of voice, which puts the plain icon back.
  const trayDeafened = myVoice?.deafened ?? false;
  const trayPushToTalk = myVoice?.pushToTalk ?? false;
  const trayPlace = voicePlace.current ? placeWords(voicePlace.current) : null;
  useEffect(() => {
    if (!isTauri()) return;
    const inVoice = voiceServer !== null;
    // `sharing` only while you share: left out, the shell takes it as no share.
    const where = inVoice ? { deafened: trayDeafened, pushToTalk: trayPushToTalk, place: trayPlace, ...(traySharing ? { sharing: true } : {}) } : {};
    const update = trayUpdateText !== null && trayUpdateTip !== null ? { update: { text: trayUpdateText, tip: trayUpdateTip } } : {};
    void invoke("next_tray_voice", { inVoice, muted: trayMuted, ...where, ...update }).catch(() => undefined);
  }, [voiceServer, trayMuted, trayDeafened, trayPushToTalk, trayPlace, traySharing, trayUpdateText, trayUpdateTip]);
  // The phone's call bar (#429): while in voice, the one notification it
  // shows, which keeps the call going with the phone locked
  // (src-tauri/src/phone_call.rs). Gone when the call is. Not before the
  // microphone is open: Android runs the call's service only once Linger may
  // use the microphone, and stopped the app when the bar came while it was
  // still asking (#842).
  const micOpen = voiceState?.myVoice ? voiceState.myVoice.audio !== "opening" : false;
  const barPlace = onPhone() && voice && micOpen ? voice.where : null;
  const barMuted = voice?.muted ?? false;
  const barDeafened = voice?.deafened ?? false;
  useEffect(() => {
    if (!isTauri() || !onPhone()) return;
    const bar = barPlace === null ? null : { where: barPlace, muted: barMuted, deafened: barDeafened };
    void invoke("phone_call_bar", { bar }).catch(() => undefined);
  }, [barPlace, barMuted, barDeafened]);
  // Its Mute, Unmute and Leave, pressed from outside the app (MainActivity),
  // do what the voice bar's own buttons do.
  const barVoice = useRef(voice);
  barVoice.current = voice;
  useEffect(() => {
    if (!onPhone()) return;
    const pressed = (event: Event) => {
      const now = barVoice.current;
      if (!now || !(event instanceof CustomEvent)) return;
      if (event.detail === "mute") now.onMute(true);
      else if (event.detail === "unmute" && now.deafened) now.onDeafen(false);
      else if (event.detail === "unmute") now.onMute(false);
      else if (event.detail === "leave") now.onLeave();
    };
    window.addEventListener("linger:callbar", pressed);
    return () => window.removeEventListener("linger:callbar", pressed);
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    let stop: (() => void) | null = null;
    let gone = false;
    void tauriBus()
      .listen<unknown>("next:hidden", () => {
        if (!firstTimeInTray(localStore())) return;
        const notice = trayNotice(desktopOf(navigator.userAgent), voicePlace.current);
        void showNotice(notice.title, notice.body);
      })
      .then((unlisten) => {
        if (gone) unlisten();
        else stop = unlisten;
      });
    return () => {
      gone = true;
      stop?.();
    };
  }, []);

  // The conversation showing beside the list: its row in the list is marked (#351).
  const besideTab = unfolded && tabs.active !== null && !isTool(tabs.active) ? tabs.active : null;
  // Each server's listing is made again only when something it's made from
  // changes, so an event on one server draws that server's section and no
  // other (#533).
  const listed = useRef(new Map<string, { from: readonly unknown[]; listing: ServerListing }>());
  // This phone's notifications from each server (#830), for a held room's menu.
  const pushes = useSyncExternalStore(onPhonePush, allPhonePush);
  const listings = useMemo(
    () =>
      ordered.flatMap((session): ServerListing[] => {
        const state = states[session.baseUrl];
        if (!state) return [];
        const { api, baseUrl } = session;
        const isQuiet = quiet.has(baseUrl);
        const showingHere = besideTab?.server === baseUrl ? besideTab.roomId : null;
        const from = [api, state, now, isQuiet, infos[baseUrl], showingHere, pushes[baseUrl]];
        const held = listed.current.get(baseUrl);
        if (held && held.from.every((one, at) => one === from[at])) return [held.listing];
        const model = keepSame(held?.listing.model ?? null, listModel(state, now));
        const listing = listingOf(api, baseUrl, state, model, isQuiet, infos[baseUrl], showingHere);
        listed.current.set(baseUrl, { from, listing });
        return [listing];
      }),
    [ordered, states, now, quiet, infos, besideTab?.server, besideTab?.roomId, pushes],
  );

  // Files shared to Linger from the phone's share sheet (#785): what's
  // waiting in the shell's inbox, and the sheet asking which conversation
  // it's for (core/shareInbox.ts). The chosen one opens with them in its box.
  // `showing` is the share the sheet asks about, read again once a pick has
  // the files: closing the sheet, or a newer share, while it read means
  // nothing goes anywhere (#792). A share finished with is never shown again,
  // though a look may still find it before the shell has deleted it.
  const [shared, setShared] = useState<Share | null>(null);
  const showing = useRef<Share | null>(null);
  const finished = useRef(new Set<string>());
  const showShare = useCallback((next: Share | null) => {
    const live = next !== null && !finished.current.has(next.id) ? next : null;
    showing.current = live;
    setShared(live);
  }, []);
  const finishShare = useCallback(
    (id: string) => {
      finished.current.add(id);
      showShare(null);
      void sharedDone(askShell, id);
    },
    [showShare],
  );
  useEffect(() => (isTauri() && onPhone() ? watchShares({ bus: tauriBus(), window, document }, askShell, showShare) : undefined), [showShare]);
  const shareSections = useMemo(() => shareTargets(listings), [listings]);
  // The list the iPhone's share window picks from (#820).
  // Every server signed in, those still being reached and those waiting for
  // a newer app too: none of them goes off the share window's list (#825).
  const signedInServers = useMemo(
    () => [...ordered.map((session) => session.baseUrl), ...waiting.map((server) => server.baseUrl), ...blocked.map((server) => server.baseUrl)],
    [ordered, waiting, blocked],
  );
  useShareWindowList(isTauri() && onIPhone(), signedInServers, listings, shareStatus);
  const pickShare = useCallback(
    async (target: ShareTarget) => {
      const share = showing.current;
      if (share === null) return null;
      const { files, problem } = await readShared(askShell, share);
      if (showing.current?.id !== share.id) return null;
      if (files.length === 0) return problem ?? "Linger couldn't open what was shared. Try sharing it again.";
      finishShare(share.id);
      holdForConversation(keyOf({ server: target.server, roomId: target.roomId }), files, problem);
      openBeside.current(target.server, target.roomId);
      return null;
    },
    [finishShare],
  );
  const dropShare = useCallback(() => {
    if (showing.current !== null) finishShare(showing.current.id);
  }, [finishShare]);

  // One server: your status and away from the top card, as before.
  const only = !sectioned && ordered.length === 1 ? ordered[0] : undefined;
  const onlyMe = only ? (states[only.baseUrl]?.me ?? null) : null;
  const you = useMemo(() => (only && onlyMe !== null ? youOn(only, onlyMe) : undefined), [only, onlyMe]);

  // Several servers: away on the ones you tick, each answering for itself.
  const everywhere = useMemo(() => (sectioned && signedIn.length > 0 ? awayEverywhere(signedIn) : undefined), [sectioned, signedIn]);
  // Servers that need a newer app (#793): a dimmed section each.
  const blockedRows = useMemo(
    () => blockedHere.map(({ baseUrl }): BlockedListing => ({ id: baseUrl, name: infos[baseUrl]?.name ?? hostOf(baseUrl), accent: infos[baseUrl]?.accent_key ?? null })),
    [blockedHere, infos],
  );

  // Back at the computer while still away (#392): the top card says so once,
  // with I'm back right there. Away is something you choose (SPEC §4.6), so
  // nothing here ever sets you back.
  const awayAnywhere = ordered.some((session) => (states[session.baseUrl]?.me?.status?.away_message ?? "") !== "");
  const [backWhileAway, setBackWhileAway] = useState(false);
  useEffect(() => onBack(() => setBackWhileAway(true)), []);
  useEffect(() => {
    if (!awayAnywhere) setBackWhileAway(false);
  }, [awayAnywhere]);
  const nudge = useMemo(() => (backWhileAway && awayAnywhere ? nudgeWith(setBackWhileAway) : undefined), [backWhileAway, awayAnywhere]);

  // The foot's standing lines (decision 1): a server that isn't connected
  // after a few seconds, a keyring that can't keep sign-ins, a server you
  // host needing you or behind, updates (above).
  // When each server stopped being connected. Worked out afresh on every
  // draw from the last one: a second draw of the same moment changes nothing.
  const trouble = useRef<ReadonlyMap<string, number>>(new Map());
  const drawnAt = Date.now();
  trouble.current = troubleSince(trouble.current, new Map(ordered.map((session) => [session.baseUrl, states[session.baseUrl]?.status.kind ?? "offline"])), drawnAt);
  const notesNow = listNotes(
    ordered.map((session) => ({
      server: session.baseUrl,
      name: infos[session.baseUrl]?.name ?? hostOf(session.baseUrl),
      status: states[session.baseUrl]?.status ?? { kind: "offline" },
      troubleSince: trouble.current.get(session.baseUrl) ?? null,
    })),
    keyringNotice,
    updateNotes({
      check: update,
      updated,
      putOff: (version) => putOffNow(localStore(), version, drawnAt),
      problem: updateProblem,
      step: updateStep,
      now: drawnAt,
      tooOld: blockedHere.map(({ baseUrl, oldest }) => ({ server: baseUrl, name: infos[baseUrl]?.name ?? hostOf(baseUrl), oldest })),
      others: ordered.length + waiting.length > 0,
      phone: onPhone() ? (onIPhone() ? "iphone" : "android") : null,
    }),
    drawnAt,
    waiting.map((one) => ({ server: one.baseUrl, name: hostOf(one.baseUrl), why: one.why })),
    thisDevice(onPhone()),
    // Only the host's own servers say how their machine is (#582), and
    // which release they run (#772).
    ordered.flatMap((session) => {
      const info = infos[session.baseUrl];
      return info?.health ? [{ server: session.baseUrl, name: info.name, health: info.health, runs: runs[session.baseUrl] ?? null }] : [];
    }),
    newest,
    // Voice that ended while iOS had let go of the phone's window (#851):
    // its line, with Join, until you join again or wave it off.
    ordered.flatMap((session) => {
      const state = states[session.baseUrl];
      const out = state?.voiceOut;
      if (!state || out?.why !== "away" || state.myVoice?.roomId === out.roomId) return [];
      // A room deleted, or left, while Linger was away has no voice to join again.
      if (![...state.rooms, ...state.dms].some((room) => room.id === out.roomId)) return [];
      return [{ server: session.baseUrl, roomId: out.roomId, where: voiceWhere(state, out.roomId) }];
    }),
  );
  // The same lines as last time are the same list, so they aren't drawn again for nothing (#533).
  const notesHeld = useRef(notesNow);
  if (JSON.stringify(notesHeld.current) !== JSON.stringify(notesNow)) notesHeld.current = notesNow;
  const notes = notesHeld.current;
  // Nothing else draws the list when a connection's grace runs out, so a
  // timer does, once, at the first one due.
  const [, wake] = useState(0);
  useEffect(() => {
    const due = [...trouble.current.values()].map((since) => since + TROUBLE_GRACE_MS - Date.now()).filter((ms) => ms > 0);
    if (due.length === 0) return;
    const timer = window.setTimeout(() => wake((n) => n + 1), Math.min(...due) + 50);
    return () => window.clearTimeout(timer);
  });

  // Arrivals (decisions 12 and 13): somebody came into a room. Worked out by
  // comparing where everybody is with where they were, per server, from the
  // server's first word on: a new session (connecting, reconnecting) starts
  // afresh rather than reading as everybody arriving at once. None from a
  // Quiet server, and no cards in quiet hours.
  const [arrivals, setArrivals] = useState<ArrivalCard[]>([]);
  const where = useRef(new Map<string, { session: string; where: WhereAll }>());
  const lastCard = useRef(new Map<string, number>());
  const lastChime = useRef(new Map<string, number>());
  useEffect(() => {
    const now = Date.now();
    const cardsOn = loadArrivalCards(localStore()) && !cardsHushed(loadSoundPrefs(), new Date(now));
    const fresh: ArrivalCard[] = [];
    let chime = false;
    for (const session of ordered) {
      const state = states[session.baseUrl];
      if (!state?.me || state.sessionId === null) continue;
      const before = where.current.get(session.baseUrl);
      const nowWhere = whereAll(state.presence);
      where.current.set(session.baseUrl, { session: state.sessionId, where: nowWhere });
      if (!before || before.session !== state.sessionId || quiet.has(session.baseUrl)) continue;
      // Rooms only: a server from before 0.4.1 still says who is in which DM.
      const rooms = new Map(state.rooms.filter((room) => room.kind === "room").map((room) => [room.id as string, roomWords(room)]));
      for (const { userId, roomId } of arrivalsBetween(before.where, nowWhere, state.me.id, new Set(rooms.keys()))) {
        const key = `${session.baseUrl} ${userId}`;
        if (cardsOn && due(lastCard.current.get(key), now, CARD_EVERY_MS)) {
          lastCard.current.set(key, now);
          fresh.push({
            server: session.baseUrl,
            id: `${key} ${now}`,
            at: now,
            who: state.users.find((user) => user.id === userId) ?? null,
            room: rooms.get(roomId) ?? "a room",
            serverName: several ? (infos[session.baseUrl]?.name ?? hostOf(session.baseUrl)) : null,
          });
        }
        if (due(lastChime.current.get(key), now, CHIME_EVERY_MS)) {
          lastChime.current.set(key, now);
          chime = true;
        }
      }
    }
    // At most three at a time: the newest.
    if (fresh.length > 0) setArrivals((held) => [...held, ...fresh].slice(-3));
    // The door chime is off unless somebody turned it on, and quiet hours hold it (lib/sound.ts).
    if (chime) void playSound("door").catch(() => undefined);
  }, [states, ordered, quiet, several, infos]);
  const arrivalGone = useCallback((id: string) => setArrivals((held) => held.filter((card) => card.id !== id)), []);

  // Knocks on your door (SPEC §4.9), from every server, even a quiet one's:
  // the newest few, however many servers they came from (#512). One left
  // out has had its eight seconds by the time the others go, so it never
  // comes back.
  const knocksHeld = useRef<KnockCard[]>([]);
  const knocks = useMemo((): KnockCard[] => {
    const now = ordered
      .flatMap((session): KnockCard[] => {
        const state = states[session.baseUrl];
        if (!state) return [];
        return state.knocks.map((one) => ({
          server: session.baseUrl,
          id: one.id,
          at: one.at,
          from: state.users.find((user) => user.id === one.from) ?? null,
          serverName: several ? (infos[session.baseUrl]?.name ?? hostOf(session.baseUrl)) : null,
        }));
      })
      .filter((card) => Date.now() - card.at < KNOCK_TTL_MS)
      .sort((a, b) => a.at - b.at)
      .slice(-MAX_KNOCK_CARDS);
    // The same cards as last time, nothing new: the same list, so they aren't drawn again (#533).
    const held = knocksHeld.current;
    const same =
      now.length === held.length &&
      now.every((card, at) => {
        const was = held[at];
        return was !== undefined && card.server === was.server && card.id === was.id && card.at === was.at && card.from === was.from && card.serverName === was.serverName;
      });
    if (!same) knocksHeld.current = now;
    return knocksHeld.current;
  }, [ordered, states, several, infos]);

  // Each knock that arrives while the list is open rocks it once (#211). The
  // ones already here when it opened are old news.
  const [rock, setRock] = useState(0);
  const knocksSeen = useRef<Set<string> | null>(null);
  useEffect(() => {
    const keys = knocks.map((card) => `${card.server} ${card.id}`);
    const seen = knocksSeen.current;
    knocksSeen.current = new Set(keys);
    if (seen !== null && keys.some((key) => !seen.has(key))) setRock((count) => count + 1);
  }, [knocks]);

  // A phone's app is closed the phone's way, never with a button of ours (SPEC §4.15).
  const closeList = isTauri() && !onPhone() ? closeListWindow : undefined;
  return (
    <>
      {signedIn.map((session) => (
        // A while in the background, the phone's connections close, but not
        // the one carrying a call: the call bar holds the app up (#429).
        <ServerLink
          key={session.baseUrl}
          session={session}
          onInfo={onInfo}
          onBlocked={onBlocked}
          again={infoAsks[session.baseUrl] ?? 0}
          paused={(backgrounded && session.baseUrl !== voiceServer) || offline}
        />
      ))}
      <div
        ref={app}
        className="nx-app"
        data-side={unfolded ? layout : "folded"}
        // What Back from the top screen shows, which an iPhone's swipe back shows under it as it goes (#697).
        data-under={onPhone() && tabs.open.length === 1 ? "list" : undefined}
        style={{ "--list-width": `${shown.list}px` } as CSSProperties}
      >
        <div className="nx-app-list">
          {toKeep !== null ? (
            // Before anything that came meanwhile, a link for another server say: that shows once this is put down.
            <KeepNote
              note={toKeep}
              phone={onPhone()}
              onGo={putDownNote}
              below={voice ? <VoiceDock {...voice} /> : undefined}
              onClose={unfolded ? undefined : closeList}
            />
          ) : adding ? (
            <SignInView
              key={addingFrom?.n ?? 0}
              actions={addingActions}
              keyringNotice={keyringNotice}
              offered={addingFrom?.link}
              adding
              below={voice ? <VoiceDock {...voice} /> : undefined}
              onCancel={() => setAdding(false)}
              onClose={unfolded ? undefined : closeList}
            />
          ) : (
            <ListView
              servers={listings}
              blocked={blockedRows}
              voice={voice}
              you={you}
              onEditProfile={editProfile}
              everywhere={everywhere}
              nudge={nudge}
              onQuiet={onQuiet}
              onMove={onMove}
              onProfileOn={editProfileOn}
              onSettings={openSettings}
              onMedia={openMedia}
              onSearch={openSearch}
              notices={<KnockCards cards={knocks} onGone={dismissKnock} arrivals={arrivals} onArrivalGone={arrivalGone} />}
              rock={rock}
              notes={
                <ListNotes
                  notes={notes}
                  updates={updateActions}
                  onRetry={onRetry}
                  onHost={openServerSettings}
                  onHostGuide={openHostGuide}
                  onJoinVoice={joinVoiceAgain}
                  onForgetVoiceOut={forgetVoiceOut}
                />
              }
              onUnfold={!onPhone() && !unfolded && tabs.open.length > 0 ? unfoldAgain : undefined}
              onClose={unfolded ? undefined : closeList}
            />
          )}
        </div>
        {unfolded && layout === "beside" ? (
          // Dragged, or moved with the arrows: the list's width, kept on this
          // computer, and the one folding goes back to. The window stays
          // the size it is; the conversations take what's left.
          <Splitter
            label="Width of your list"
            value={shown.list}
            min={LIST_MIN}
            max={widestList(width)}
            reset={LIST_WIDTH}
            onChange={widenList}
          />
        ) : null}
        {unfolded ? (
          <SidePane
            apis={apis}
            intend={intendHere}
            tabs={tabs}
            setTabs={setTabs}
            first={first}
            bind={bind}
            show={showChat}
            searchAsk={searchAsk}
            onPopOutTool={openToolWindow}
            voiceControl={voiceControl}
            onFold={fold}
            onClose={closeList}
            onBack={onPhone() ? goBack : undefined}
            inVoice={inVoice}
          />
        ) : null}
      </div>
      {phoneSettings ? (
        <div className="nx-phone-over">
          <Settings holder={phoneHolder} />
        </div>
      ) : null}
      {shared !== null && listings.length > 0 && !adding && toKeep === null ? <ShareSheet waiting={shared.files} sections={shareSections} onPick={pickShare} onClose={dropShare} /> : null}
    </>
  );
}

/** A save's outcome as the top card wants it: null, or what went wrong in words. */
async function said(saving: Promise<unknown>): Promise<string | null> {
  try {
    await saving;
    return null;
  } catch (error: unknown) {
    // The server's own words when it has any (PROTOCOL §1: written to be shown).
    return error instanceof ApiError ? error.message : "Couldn't save that. The server didn't answer.";
  }
}

/** Your bank of away messages (#708), kept on this device only. */
const AWAY_BANK = "linger.next.awayBank";
/** Before #708: only your own recent messages, the built-in ones added when shown. The bank starts from it. */
const RECENT_AWAY = "linger.next.recentAway";

function loadAwayBank(): string[] {
  try {
    const kept = window.localStorage.getItem(AWAY_BANK);
    if (kept !== null) return bankOf(JSON.parse(kept)) ?? startingBank([]);
    const recent: unknown = JSON.parse(window.localStorage.getItem(RECENT_AWAY) ?? "[]");
    return startingBank(Array.isArray(recent) ? recent.filter((item): item is string => typeof item === "string") : []);
  } catch {
    return startingBank([]);
  }
}

function saveAwayBank(bank: string[]): void {
  try {
    window.localStorage.setItem(AWAY_BANK, JSON.stringify(bank));
    window.localStorage.removeItem(RECENT_AWAY);
  } catch {
    // Storage refused: the built-in ones still work, this is a convenience.
  }
}

function forgetAwayMessage(message: string): void {
  saveAwayBank(forgetAway(loadAwayBank(), message));
}

/**
 * Open a DM with somebody: the server finds the one you already have, or makes
 * it (SPEC §4.13), and the chat window shows it.
 */
async function messageWith(api: ServerSession["api"], user: User): Promise<void> {
  try {
    const dm = await api.openDm([user.id]);
    noteDm(api.baseUrl, dm);
    openChat(api.baseUrl, dm.id);
  } catch (error: unknown) {
    console.error("could not open a DM", error);
  }
}

/**
 * A person clicked in the list (#351): your DM with them, beside the list as
 * a preview the next person takes over until it's kept, or in a window of
 * its own when everything opens in one. Made first if you've never talked.
 */
async function openPerson(api: ServerSession["api"], user: User, dm: RoomId | null): Promise<void> {
  if (dm !== null) {
    openChat(api.baseUrl, dm, undefined, true);
    return;
  }
  try {
    const made = await api.openDm([user.id]);
    noteDm(api.baseUrl, made);
    openChat(api.baseUrl, made.id, undefined, true);
  } catch (error: unknown) {
    console.error("could not open a DM", error);
  }
}

/**
 * Open the DM with exactly these people from the new-message picker: the
 * server hands back the one you already have, or makes it (SPEC §4.13).
 */
async function startDm(api: ServerSession["api"], people: User[]): Promise<string | null> {
  try {
    const dm = await api.openDm(people.map((person) => person.id));
    noteDm(api.baseUrl, dm);
    openChat(api.baseUrl, dm.id);
    return null;
  } catch (error: unknown) {
    return error instanceof ApiError || error instanceof TransportError ? error.message : "Couldn't open the DM.";
  }
}

/**
 * Leave a group DM (#565). The server tells every window it's gone, so its
 * row, tab and window go by themselves; this only asks.
 */
async function leaveDm(api: ServerSession["api"], roomId: RoomId): Promise<string | null> {
  try {
    await api.leaveDm(roomId);
    return null;
  } catch (error: unknown) {
    return error instanceof ApiError || error instanceof TransportError ? error.message : "Couldn't leave the group.";
  }
}

/** Tell the desktop shell what closing the list does (src-tauri/src/tray.rs). */
function closeToTray(on: boolean): void {
  if (!isTauri()) return;
  void invoke("next_close_to_tray", { on }).catch((error: unknown) => console.error("could not set what closing the list does", error));
}

/** The desktop shell's window commands (src-tauri/src/window.rs); only this window may call them. */
const shell: WindowOpener = {
  side: (server, roomId, messageId, preview, watch) => showBeside?.(server, roomId, messageId, preview, watch),
  conversation: (server, roomId, kind, messageId, watch) => {
    if (!isTauri()) return;
    void invoke("next_open_conversation", { server, room: roomId, kind, message: messageId ?? null, watch: watch ?? null }).catch((error: unknown) =>
      console.error("could not open the conversation's window", error),
    );
  },
  settings: (section, server) => {
    // The phone's one window draws Settings over the list (SPEC §4.15).
    if (showSettingsHere) {
      showSettingsHere(section, server);
      return;
    }
    if (!isTauri()) return;
    void invoke("next_open_settings", { section: section ?? null, server: server ?? null }).catch((error: unknown) => console.error("could not open Settings", error));
  },
  // Media and Search open where conversations do: beside the list, or in
  // a window of their own when everything opens in its own (#337).
  tool: (which) => {
    if (showToolBeside && loadMode(localStore()) !== "windows") showToolBeside(which);
    else openToolWindow(which);
  },
};

/** Media or Search in a window of its own (decision 15): popped out, or every conversation in its own window. */
/**
 * One server's part of the list. Made out here rather than inside the list
 * window, so its functions hold only what they're made from: a listing is
 * kept for as long as its server doesn't change, and one made in there would
 * keep that whole drawing of the window alive with it (#533, #534).
 */
function listingOf(
  api: ServerSession["api"],
  baseUrl: string,
  state: GatewayState,
  model: ListModel,
  isQuiet: boolean,
  info: ListedInfo | undefined,
  showingHere: RoomId | null,
): ServerListing {
  const me = state.me;
  return {
    id: baseUrl,
    name: info?.name ?? hostOf(baseUrl),
    accent: info?.accent_key ?? null,
    model,
    header: serverHeader(state, model, isQuiet),
    quiet: isQuiet,
    speaking: talkingNow(state),
    onOpenRoom: (room) => openChat(baseUrl, room),
    onOpenDm: (room) => openChat(baseUrl, room),
    onOpenPerson: (user, dm) => void openPerson(api, user, dm),
    onMessage: (user) => void messageWith(api, user),
    onKnock: (user) => knockOn(api, user.id),
    safetyFor: (user) => cardSafety(api, state, user),
    // The host, with a report open (T-1605): Settings, People, where they are.
    onReports: (state.reports?.length ?? 0) > 0 ? () => shell.settings("people", baseUrl) : undefined,
    onStartDm: (people) => startDm(api, people),
    onLeaveDm: (room) => leaveDm(api, room),
    onHost: (section) => shell.settings(section, baseUrl),
    // Only where it can be turned on: a server too old for it, or whose
    // host turned it off, has nothing for a held room to raise.
    roomPush: onPhone() && pushSupport(info) === "on" ? roomPushOn(api, baseUrl, info) : undefined,
    showing: showingHere,
    saveLine: me ? (line) => said(saveStatus(api, withLine(me.status, line))) : undefined,
  };
}

// What the list hands its parts, made out here so each holds only what it's
// handed: one made inside the list window, and kept, keeps that whole
// drawing of the window alive with it (#534).

/** A room's notifications on this phone, from `baseUrl` (#830), for its held menu. */
function roomPushOn(api: ServerSession["api"], baseUrl: string, info: ListedInfo | undefined): RoomPush {
  const now = phonePush(baseUrl);
  return {
    on: now.on,
    choice: (room) => roomChoice(now.settings, room),
    set: (room, choice) => changePush(api, baseUrl, info ?? {}, (now) => withRoom(now, room, choice)),
    settings: () => shell.settings("notifications", baseUrl),
  };
}

/** The link the shell is holding for the paste box, once (#607, src-tauri/src/deep_link.rs). */
/** The shell, asked from the page: `invoke`, in the shape `lib/shellDrops.ts` takes. */
function askShell(command: string, args?: Record<string, unknown>): Promise<unknown> {
  return invoke(command, args);
}

function takeOfferedLink(): Promise<string | null> {
  return invoke<string | null>("link_offered");
}

/** Adding a server: the sign-in, checked first against the servers you're already on. */
function addingWith(
  accounts: Accounts,
  setAdding: (adding: boolean) => void,
  alreadyOn: { current: (baseUrl: string) => string | null },
  setToKeep: Dispatch<SetStateAction<NoteToKeep | null>>,
): SignInActions {
  const actions = signInActions(
    (baseUrl) => new PublicApi(baseUrl),
    async (baseUrl, auth, note) => {
      setToKeep((held) => noteAfter(held, baseUrl, note));
      await accounts.reauthenticate(baseUrl, auth);
      setAdding(false);
    },
    thisVersion,
  );
  return {
    ...actions,
    check: async (pasted) => {
      const read = readPasted(pasted);
      const problem = "link" in read ? alreadyOn.current(read.link.baseUrl) : null;
      return problem === null ? actions.check(pasted) : { problem };
    },
  };
}

/** One server: your status and away from the top card. */
function youOn({ api, baseUrl }: ServerSession, me: User): YouActions {
  return {
    awayChoices: loadAwayBank,
    forgetAway: forgetAwayMessage,
    saveLine: (line) => said(saveStatus(api, withLine(me.status, line))),
    goAway: async (message) => {
      const problem = await said(saveStatus(api, withAway(me.status, message)));
      if (problem === null) {
        setAway(baseUrl, message);
        saveAwayBank(rememberAway(loadAwayBank(), message));
      }
      return problem;
    },
    comeBack: async () => {
      const problem = await said(saveStatus(api, withAway(me.status, null)));
      if (problem === null) setAway(baseUrl, null);
      return problem;
    },
  };
}

/** Several servers: away on the ones you tick, each answering for itself, from what it holds when you do. */
function awayEverywhere(signedIn: readonly ServerSession[]): AwayEverywhere {
  const each = async (servers: string[], message: string | null): Promise<Record<string, string | null>> => {
    const answers = await Promise.all(
      servers.map(async (server): Promise<[string, string | null]> => {
        const session = signedIn.find((one) => one.baseUrl === server);
        const me = serverState(server).me;
        if (!session || !me) return [server, "You're not signed in there any more."];
        const problem = await said(saveStatus(session.api, withAway(me.status, message)));
        if (problem === null) setAway(server, message);
        return [server, problem];
      }),
    );
    return Object.fromEntries(answers);
  };
  return {
    awayChoices: loadAwayBank,
    forgetAway: forgetAwayMessage,
    goAway: async (message, servers) => {
      const answers = await each(servers, message);
      if (Object.values(answers).some((problem) => problem === null)) saveAwayBank(rememberAway(loadAwayBank(), message));
      return answers;
    },
    comeBack: (servers) => each(servers, null),
  };
}

/** Back at the computer while still away (#392): waving the line off. */
function nudgeWith(setBackWhileAway: (back: boolean) => void): AwayNudge {
  return { onDismiss: () => setBackWhileAway(false) };
}

// The list's buttons into Settings, Media and Search: the same functions
// every time, so the parts handed them aren't drawn again for them (#533).
function editProfile(): void {
  shell.settings("profile");
}
function openSettings(): void {
  shell.settings();
}
/** Tell Settings where an update somebody pressed for is, or how it went (#794 review, #1097). */
function tellUpdate(said: UpdateSaid): void {
  if (!isTauri()) return;
  void tauriBus()
    .broadcast(UPDATE_SAID, said)
    .catch(() => undefined);
}
/** A server you host is behind (#772): the host guide's "Updating the server". */
function openHostGuide(): void {
  openExternal(HOST_UPDATE_GUIDE_URL);
}
/**
 * Whether the list window is on screen, so Linger comes back after an update
 * the way it was: in the tray if the list was there (#772).
 */
async function shownNow(): Promise<boolean> {
  if (!isTauri()) return true;
  try {
    return await getCurrentWindow().isVisible();
  } catch {
    return true;
  }
}
/** A server you host needs you (#582): Hosting → Server, for that one. */
function openServerSettings(server: string): void {
  shell.settings("server", server);
}
/** Who you are on one of your servers (#719): its menu's Edit your profile here. */
function editProfileOn(server: string): void {
  shell.settings("profile", server);
}
function openMedia(): void {
  shell.tool("media");
}
function openSearch(): void {
  shell.tool("search");
}

/** Close the list window, as its close button does. */
function closeListWindow(): void {
  void getCurrentWindow().close();
}

/** A conversation, from the side: shown where conversations open, at a message if one is named. */
function showChat(server: string, roomId: RoomId, messageId?: MessageId): void {
  openChat(server, roomId, messageId);
}

function openToolWindow(which: "media" | "search"): void {
  if (!isTauri()) return;
  void invoke("next_open_tool", { which }).catch((error: unknown) => console.error(`could not open ${which}`, error));
}

/** This computer's storage, or none where it's refused. */
function localStore(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** This window's sharing, once it has started: it knows which conversations have their own windows. */
let sharing: Sharing | null = null;
/** Beside the list, once the list is drawn (`openBeside` in `Servers`). */
let showBeside: ((server: string, roomId: RoomId, messageId?: MessageId, preview?: boolean, watch?: string) => void) | null = null;
/** Media or Search beside the list, once it's drawn. */
let showToolBeside: ((which: "media" | "search") => void) | null = null;
/** Settings over the list, on the phone only, once the list is drawn. */
let showSettingsHere: ((section?: string, server?: string) => void) | null = null;
/** A scope with every section in it, to check a section asked for against. */
const EVERY_SECTION = { hosting: "any", severalServers: true, windows: true };

/**
 * Show a conversation: in its own window if it was popped out into one,
 * otherwise where conversations open (core/share.ts, `open`): beside the
 * list, or each in a window of its own. `watch`: a share in its voice to
 * watch there, by session (#746).
 */
function openChat(server: string, room: RoomId, messageId?: MessageId, preview = false, watch?: string): void {
  if (sharing) sharing.open(server, room, messageId, { preview, ...(watch === undefined ? {} : { watch }) });
  else showBeside?.(server, room, messageId, preview, watch);
}

/** Something this computer kept, or null where storage is refused. */
function stored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

/**
 * Bring the list window forward for a conversation opened from elsewhere (a
 * banner, a window of its own): out of the tray, unminimized, focused. Not
 * when it has the focus already: some desktops move the pointer to a window
 * an app focuses (dont-fight-the-os, #226). The shell does it, as the tray's
 * Show Linger does, so the page is told it's seen again (#594).
 */
function bringForward(): void {
  if (!isTauri() || document.hasFocus()) return;
  void invoke("next_show_list").catch(() => undefined);
}

/**
 * Unfolding: the window grows to the right by the conversations' width,
 * leftwards where its screen ends (core/side.ts). A maximized window, or one
 * the desktop sizes itself (a tiling desktop), keeps its size, and the
 * conversations fit what they get. Where the screen ends is the page's own
 * view (core/screen.ts), never the shell's monitor, which can crash the
 * packaged Linux app (#628).
 */
async function growBeside(side: Side): Promise<void> {
  try {
    const current = getCurrentWindow();
    if (await current.isMaximized()) return;
    const factor = await current.scaleFactor();
    const inner = (await current.innerSize()).toLogical(factor);
    const at = (await current.outerPosition()).toLogical(factor);
    const outer = (await current.outerSize()).toLogical(factor);
    const seen = pageScreen();
    const screen = seen ? screenAround({ x: at.x, width: outer.width }, seen) : null;
    const target = unfolding({ x: at.x, width: inner.width }, screen, side, loadScale() / 100);
    if (!target) return;
    if (target.x !== null) await current.setPosition(new LogicalPosition(target.x, at.y));
    await current.setSize(new LogicalSize(target.width, inner.height));
  } catch {
    // A desktop that won't move or size the window: it stays as it is.
  }
}

/** Folding: back to the list's width, where the desktop lets it. */
async function shrinkToList(side: Side): Promise<void> {
  try {
    const current = getCurrentWindow();
    if (await current.isMaximized()) return;
    const factor = await current.scaleFactor();
    const inner = (await current.innerSize()).toLogical(factor);
    const width = folding(side, loadScale() / 100);
    if (inner.width > width) await current.setSize(new LogicalSize(width, inner.height));
  } catch {
    // A desktop that won't size the window: the list fills it.
  }
}

/** What a clicked banner says it leads to, if it says it properly (`src-tauri/src/notifications.rs`). */
function bannerTarget(payload: unknown): { server: string; room: RoomId; message: MessageId } | null {
  if (typeof payload !== "object" || payload === null) return null;
  const server: unknown = Reflect.get(payload, "server");
  const room: unknown = Reflect.get(payload, "room");
  const message: unknown = Reflect.get(payload, "message");
  if (typeof server !== "string" || typeof room !== "string" || typeof message !== "string") return null;
  return { server, room, message };
}

/**
 * The voice bar: what it shows comes from the store (core/voice.ts); its
 * controls act here, in the owner, which keeps the voice seat.
 */
function voiceDock(
  state: GatewayState,
  speaking: ReadonlySet<string>,
  server: string,
  talkKey: string,
  screen: { api: ServerSession["api"] | null; share: ScreenShareState | null; stopped: string | null; sound: boolean; qualities: ScreenQuality[]; newer: boolean } | null,
  watchOn: boolean,
): VoiceDockProps | undefined {
  const model = voiceModel(state, speaking, talkKeyName(talkKey));
  if (model === null) return undefined;
  const watch = watchOn ? watchOf(state, server, model.roomId) : null;
  return {
    ...model,
    ...(screen ? { share: { ...shareOf(state, server, model.roomId, screen), stopped: screen.stopped } } : {}),
    ...(watch ? { watch } : {}),
    onGoToRoom: () => openChat(server, model.roomId),
    onMute: (muted) => void setVoiceMuted(server, muted).catch(() => undefined),
    onDeafen: (deafened) => void setVoiceDeafened(server, deafened).catch(() => undefined),
    onLeave: () => void leaveVoice(server).catch(() => undefined),
    onVolume: (person, volume) => {
      const session = model.people.find((one) => one.user.id === person.user.id)?.session;
      if (session) setVoiceVolume(server, session, volume);
    },
    // The host or a co-host can take somebody out of voice from their chip
    // (#423, #424); the dock never offers it on the host's chip.
    ...(canTakeOut(state) ? { onTakeOut: (person: { user: { id: string } }) => takeOutOfVoice(server, model.roomId, person.user.id) } : {}),
  };
}

/**
 * Share in the voice bar (#360), and your share while there is one: its
 * small copy when it runs in this window, and who is watching it by name,
 * from the server's word.
 */
function shareOf(
  state: GatewayState,
  server: string,
  roomId: string,
  { api, share: here, sound, qualities, newer }: { api: ServerSession["api"] | null; share: ScreenShareState | null; sound: boolean; qualities: ScreenQuality[]; newer: boolean },
): NonNullable<VoiceDockProps["share"]> {
  const mine = myScreen(state);
  const sharingHere = here !== null && here.server === server;
  const sharing = sharingHere || (mine?.sharing ?? false);
  const users = new Map(state.users.map((user) => [user.id, user.display_name]));
  const watchers = state.sessionId === null ? [] : watchersOf(state, roomId, state.sessionId).flatMap((id) => users.get(id) ?? []);
  return {
    sharing,
    unavailable: !sharing && sharersIn(state, roomId).length >= 3 ? "Three people are sharing here already." : undefined,
    sound,
    qualities,
    onShare: (quality) => {
      if (!api || state.sessionId === null) return;
      void startSharingHere({ server, api, sessionId: state.sessionId, quality, newer, sound: sound && shareSoundOn() });
    },
    onStop: stopSharingEverywhere,
    box: sharing
      ? {
          preview: sharingHere ? previewOf(here) : null,
          watching: watchingWords(watchers),
          starting: sharingHere && here.status !== "sharing",
          wentBlack: sharingHere && here.wentBlack,
          ...(sharingHere && here.sound ? { sound: here.sound } : {}),
        }
      : null,
  };
}

/**
 * Who else in your voice is sharing their screen, and Watch, for the voice
 * bar (#746): in reach whatever room you're reading. Watch opens that room's
 * conversation where conversations open, and starts watching there. A share
 * you're watching, in any window, says so instead: the server's word for
 * this connection's seat.
 */
function watchOf(state: GatewayState, server: string, roomId: RoomId): VoiceDockProps["watch"] | null {
  const users = new Map(state.users.map((user) => [user.id, user]));
  const watching = myScreen(state)?.watching ?? null;
  const sharers = sharersIn(state, roomId)
    .filter((one) => one.session !== state.sessionId)
    .flatMap((one) => {
      const user = users.get(one.userId);
      return user ? [{ session: one.session, user, watching: one.session === watching }] : [];
    });
  if (sharers.length === 0) return null;
  return { sharers, onWatch: (session) => openChat(server, roomId, undefined, false, session) };
}

function hostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}
