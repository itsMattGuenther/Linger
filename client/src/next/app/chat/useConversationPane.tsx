import { type Dispatch, type ReactNode, type SetStateAction, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Attachment } from "../../../generated/Attachment";
import type { CreatePollRequest } from "../../../generated/CreatePollRequest";
import type { CustomEmoji } from "../../../generated/CustomEmoji";
import type { Message } from "../../../generated/Message";
import type { MessageId } from "../../../generated/MessageId";
import type { RoomId } from "../../../generated/RoomId";
import type { User } from "../../../generated/User";
import { ApiError, type AuthedApi, TransportError } from "../../../lib/api";
import { useNow } from "../../../lib/clock";
import { canLeave, dmLabel, lastOneIn } from "../../../lib/dm";
import { hostsHere } from "../../../lib/host";
import {
  deleteMessage,
  deletePost,
  editMessage,
  editTitle,
  type GatewayState,
  leaveWindow,
  loadMorePosts,
  type Linked,
  loadNewer,
  loadOlder,
  lookUpLinked,
  noteDm,
  openAround,
  openPosts,
  pinMessage,
  pinPost,
  reactTo,
  askPoll,
  closePoll,
  votePoll,
  serverState,
  startedTyping,
  typingRunsOut,
  trimHistory,
  useServersAmong,
  useServersPick,
  sendReport,
  takeOutWith,
  type Where,
  keyOfWhere,
} from "../../../lib/gateway";
import { postOf } from "../../../lib/boards";
import { messageLinkOf, originOf, readMessageLink } from "../../../lib/messageLink";
import { useLinkPreviews, wantPreviews } from "../../../lib/previews";
import { absoluteUrl } from "../../../lib/url";
import { onWindows, voiceStartProblem } from "../../../lib/voice";
import { copyText } from "../../core/copy";
import { downloadFile } from "../../core/download";
import { followLink, type LinkServer } from "../../core/messageLinks";
import { linkedCardWords } from "../../core/chat/linkedCard";
import { onPhone } from "../../core/phone";
import { tauriBus } from "../../core/bus";
import { conversationIn, dmPeople, micsHere, peopleInRoom, tabModel, typingIn, voiceHere, volumesHere } from "../../core/chat/conversation";
import { keepDraft, keptDraft } from "../../core/chat/keptDrafts";
import { type MentionPerson, mentionable as mentionableIn } from "../../core/chat/mentions";
import { foldMotd, motdFolded } from "../../core/chat/motd";
import { clipboardImageReader } from "../../core/chat/paste";
import { type VoiceStrip as VoiceStripModel, voiceStrip } from "../../core/chat/voice";
import { knockOfflineLine, knockOn } from "../../core/knock";
import { cardSafety, hostName, reportsReachCohosts, said } from "../../core/safety";
import { personRow, talkingFirstIds } from "../../core/list";
import type { Intent, VoiceControlQuestion } from "../../core/share";
import { keyOf, type TabKey, tabOfTalk, talkIdOf, talkOf } from "../../core/tabs";
import { postHead, postRows, quotedTitle } from "../../core/chat/board";
import { talkingNow, voiceWhere } from "../../core/voice";
import { pressVoiceControl } from "../../core/voiceControl";
import { markerOf, type TabItem } from "../../kit";
import { PersonCard } from "../list/PersonCard";
import { useHideReactions } from "../useHideReactions";
import { hostOf, type ServerTagInfo, useServerInfos } from "../useServerInfos";
import type { Submission } from "../../core/chat/sending";
import type { ChatPane } from "./ChatView";
import { hostOf as linkHostOf } from "./LinkCard";
import type { MessageCards } from "./MessageRow";
import { usePaneScreen } from "../screen/usePaneScreen";
import type { ReactionKit } from "./Reactions";
import { useFileDrafts } from "./useFileDrafts";
import { useVoiceMessages } from "./useVoiceMessages";
import { useBoardSeen, useLanding, usePostLanding, useReading } from "./visit";

/** How long a knock's button says "Knocked" (SPEC §4.9), as on the person card. */
const KNOCKED_MS = 3_000;
/**
 * How long a refused knock's reason stays in a DM's header before their
 * status comes back (#288): long enough to read two short sentences, and the
 * same as the knock card a person gets.
 */
const REFUSED_MS = 8_000;

/** A knock from a DM's header, while there's something to show for it. */
type HeaderKnockNow = { phase: "knocking" | "knocked"; problem?: undefined } | { phase: "idle"; problem: string };

const NO_MESSAGES: readonly Message[] = [];
const NO_SERVERS: readonly string[] = [];
/**
 * How long Watch pressed in the voice bar waits for the conversation it
 * opened to show and offer the share (#746): a fresh window loading, its
 * server's details arriving. Past that, it's let go rather than starting
 * a screen later, out of nowhere.
 */
const WATCH_ASK_MS = 15_000;

/** Where your voice seat is, as a tab id, on whichever server has it. */
function voiceSeatOf(servers: Readonly<Record<string, GatewayState>>): string | null {
  for (const [server, state] of Object.entries(servers)) {
    if (state.myVoice) return keyOf({ server, roomId: state.myVoice.roomId });
  }
  return null;
}
const NO_PEOPLE: ReadonlyMap<string, User> = new Map();
const NO_MENTIONS: readonly MentionPerson[] = [];

/** Where drafts wait: this computer's storage, or none where it's refused. */
export function draftStore(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * What a place that shows conversations gives the pane: the sign-ins it
 * works through, the owner to ask for what only the owner may do, and how it
 * shows a conversation (a DM opened from a person's card).
 */
export interface PaneHost {
  apis: ReadonlyMap<string, AuthedApi>;
  intend: (intent: Intent) => Promise<void>;
  /** The showing conversation, or null. */
  active: TabKey | null;
  /** The conversation behind a tab id, for uploads that finish after their tab was left. */
  find: (id: string) => TabKey | undefined;
  /** Show this conversation where this place shows them. */
  show: (server: string, roomId: RoomId) => void;
  /** A draft that came along with the first conversation shown, from another window. */
  firstSeed?: Seed | null;
  /** On a board, the post the first conversation shows, come with it from another window (`core/handoff.ts`). */
  firstPost?: { tab: TabKey; post: MessageId } | null;
  /** The message the first conversation was opened on (a search hit, a banner), if any. */
  firstMessage?: { tab: TabKey; id: MessageId } | null;
  /** A share the first conversation was opened to watch, by session: Watch pressed in the voice bar (#746). */
  firstWatch?: { tab: TabKey; session: string } | null;
  /**
   * Mute, Deafen and Leave on the voice line. A window of its own asks the
   * list window, which answers with the sound to play (#241); beside the
   * list, the list window acts itself, as its voice bar does.
   */
  voiceControl?: (press: VoiceControlQuestion) => void;
  /** Something was typed in a conversation's box: a preview tab of it is kept (#351). */
  onTyped?: (conversation: string) => void;
  /**
   * The servers this place has tabs on, for their names and marks. Only
   * these, the showing conversation's and the open card's are followed, so
   * an event on another server draws nothing here (#533).
   */
  among?: readonly string[];
  /**
   * A window with no voice bar of its own (a popped-out conversation): your
   * share from it gets its box under the voice line (#360). Beside the list,
   * the list's voice bar has it.
   */
  shareBox?: boolean;
}

export interface ConversationPane {
  /** The showing conversation, drawn by `ChatView`; null when there's none to show. */
  pane: ChatPane | null;
  /** A person's card, opened from a name in the conversation, or null. */
  card: ReactNode;
  /** Every server's state, as the pane reads it. */
  servers: Readonly<Record<string, GatewayState>>;
  /** With several servers, every conversation says where it's from (MULTI-6). */
  several: boolean;
  serverTag: (server: string) => { name: string; color: string };
  /** A conversation's tab, as the tab row draws it, or null for one that isn't there (yet). */
  tabItem: (tab: TabKey, showing: boolean) => TabItem | null;
  /** Go to a message in a conversation once it's in reach (CONV-17). */
  goToMessage: (tab: TabKey, id: MessageId) => void;
  /** Watch a share in a conversation's voice once it shows and offers it: Watch pressed in the voice bar (#746). */
  watchShare: (tab: TabKey, session: string) => void;
  /** Put the cursor in the box: the conversation was opened, or its window was. */
  askFocus: () => void;
  /** A draft that came with a conversation from another window, for its box. */
  seedDraft: (seed: Seed) => void;
  /** On a board, show this post in the tab: it came with the tab from another window, and opens where you left off. */
  showPost: (tab: TabKey, post: MessageId) => void;
  /** Forget which post a board's tab had open: the tab closed, or moved to another window. */
  forgetPost: (tab: string) => void;
  /** What a conversation's box holds right now, so it can go along to another window: for a board's tab, the box of the post open in it. */
  draftOf: (conversation: string) => string;
  /** On a board, the post open in a tab (by the tab's id), or null: it goes along with the tab to another window. */
  postOf: (tab: string) => MessageId | null;
  /** On a board, the post open in the showing tab, or null (SPEC §4.21). */
  postShown: MessageId | null;
  /**
   * The phone's Back in a tab (by its id): on a board with a post or New
   * post open, back to the board's posts (#992). Answers whether it went
   * anywhere; when it didn't, Back is the phone's own, off the tab.
   */
  backIn: (tab: string) => boolean;
}

/**
 * The showing conversation, however it's shown: in a window of its own, or
 * as a tab beside the list (docs/design/architecture.md, "Window
 * management"). Everything about one conversation lives here: its history,
 * its box, its voice line, knocks from a DM's header, and the person card a
 * name opens. The place that holds it decides which conversation shows and
 * what surrounds it.
 */
export function useConversationPane({
  apis,
  intend,
  active,
  find,
  show,
  firstSeed = null,
  firstPost = null,
  firstMessage = null,
  firstWatch = null,
  voiceControl = askTheList,
  onTyped,
  among = NO_SERVERS,
  shareBox = false,
}: PaneHost): ConversationPane {
  // A name in a conversation opens that person's card (PPL-6), the same card
  // the list shows, beside the name. Your own opens yours, as friends see it
  // (#271).
  const [card, setCard] = useState<{ server: string; userId: string; anchor: { top: number; bottom: number; left: number } } | null>(null);
  const activeServer = active?.server ?? null;
  const cardServer = card?.server ?? null;
  const followed = useMemo(
    () => [...new Set([...among, ...(activeServer === null ? [] : [activeServer]), ...(cardServer === null ? [] : [cardServer])])],
    [among, activeServer, cardServer],
  );
  const servers = useServersAmong(followed);
  const now = useNow();
  // Bumped when the cursor should go in the box.
  const [focusAsk, setFocusAsk] = useState(1);
  const askFocus = useCallback(() => setFocusAsk((ask) => ask + 1), []);
  // Each person's knock from a DM's header, by user id, until it has nothing left to say.
  const [knocks, setKnocks] = useState<ReadonlyMap<string, HeaderKnockNow>>(new Map());
  // What each conversation's box holds, so a draft can go with it to another
  // window. On a board, the box is a post's, by its talk id (`talkIdOf`).
  const typed = useRef(new Map<string, string>());
  const typedNow = useRef(onTyped);
  typedNow.current = onTyped;
  // Which post each board's tab has open (`opened`, below), for the handlers here.
  const openedNow = useRef<ReadonlyMap<string, MessageId | "new">>(new Map());
  const onDraft = useCallback((conversation: string, text: string) => {
    typed.current.set(conversation, text);
    // Typing keeps a preview tab: the tab, whichever post on it is typed in.
    if (text.trim() !== "") typedNow.current?.(tabOfTalk(conversation));
  }, []);
  const postOf = useCallback((tab: string) => {
    const post = openedNow.current.get(tab);
    return post === undefined || post === "new" ? null : post;
  }, []);
  const draftOf = useCallback(
    (conversation: string) => {
      const post = postOf(conversation);
      return typed.current.get(post === null ? conversation : `${conversation}>${post}`) ?? "";
    },
    [postOf],
  );
  // Half-typed lines outlast their tab and a restart (decision 11).
  const keep = useMemo(() => {
    const store = draftStore();
    return store
      ? {
          load: (conversation: string) => keptDraft(store, conversation, Date.now()),
          save: (conversation: string, text: string) => keepDraft(store, conversation, text, Date.now()),
        }
      : undefined;
  }, []);
  // A draft that came with a conversation from another window.
  // On a board, keyed to the post it was written in, so it goes in that
  // post's box and no other, whichever post the tab shows first.
  const [seed, setSeed] = useState<HeldSeed | null>(() => seedFor(firstSeed));
  const seedDraft = useCallback((carried: Seed) => setSeed(seedFor(carried)), []);

  // Where a search hit or a media tile asked to open (CONV-17): the tab and
  // the message, handed to the conversation once the message is in reach.
  // One already loaded is jumped to; one further back reopens the room
  // around it first (`openAround`), which falls back to the newest page if
  // the message is gone.
  const [goTo, setGoTo] = useState<{ tab: string; id: MessageId } | null>(null);
  // Found after all (the newest page held it): nothing missed to say.
  const onWentTo = useCallback((found: boolean) => {
    setGoTo(null);
    if (found) setMissed(null);
  }, []);
  // Where a jump that couldn't reach its message landed (#1006): the tab,
  // and on a board the post, or null for a room or the board's list. It
  // says so there until the person moves in that tab, shows another tab,
  // asks for another message or sends one there, or the server says
  // `ready` again (the room loads again then).
  const [missed, setMissed] = useState<Missed | null>(null);
  // The tab on screen, and the tab a jump was asked for that hasn't shown
  // yet (it's opened as it's asked, and a quick miss can beat it to the
  // screen). A jump that misses in a tab the person has left says nothing,
  // rather than greet them with it when they come back.
  const shown = useRef<string | null>(null);
  const coming = useRef<string | null>(null);
  const missIn = useCallback((miss: Missed) => {
    if (miss.tab === shown.current || miss.tab === coming.current) setMissed(miss);
  }, []);
  // On a board, which post each tab has open, or New post (SPEC §4.21), by
  // the tab's id. A board's tab is the board; which post shows in it is the
  // tab's own, and isn't kept between runs.
  const [opened, setOpened] = useState<ReadonlyMap<string, MessageId | "new">>(() => (firstPost ? new Map([[keyOf(firstPost.tab), firstPost.post]]) : new Map()));
  openedNow.current = opened;
  // The app's own moves in a tab: a post handed back from another window, a
  // post found for a message, a board archived under New post.
  const openIn = useCallback(
    (tab: string, post: MessageId | "new" | null) =>
      setOpened((held) => {
        if ((held.get(tab) ?? null) === post) return held;
        const next = new Map(held);
        if (post === null) next.delete(tab);
        else next.set(tab, post);
        return next;
      }),
    [],
  );
  // How many times each tab has moved, by the person (a post opened, New
  // post, Back, a post started, the tab closed) or by a newer ask to go to a
  // message in it. What's asked for lands only in a tab that hasn't moved
  // since (`goingTo`): only the newest ask, and never over the person's own
  // choice. The app's own moves (`openIn`) don't count (#992 review).
  const moves = useRef(new Map<string, number>());
  const movesOf = useCallback((tab: string) => moves.current.get(tab) ?? 0, []);
  const moved = useCallback((tab: string) => {
    const next = (moves.current.get(tab) ?? 0) + 1;
    moves.current.set(tab, next);
    return next;
  }, []);
  // The person's moves.
  const moveTo = useCallback(
    (tab: string, post: MessageId | "new" | null) => {
      moved(tab);
      setMissed(null);
      openIn(tab, post);
    },
    [moved, openIn],
  );
  const showPost = useCallback((tab: TabKey, post: MessageId) => openIn(keyOf(tab), post), [openIn]);
  const forgetPost = useCallback((tab: string) => moveTo(tab, null), [moveTo]);
  // The phone's Back (SPEC §4.15): from a post, or New post, it's the
  // board's posts, before it's whatever is under the board (#992).
  // What it asks is updated at once, not at the next drawing: a second
  // Back straight after the first is the board's, not the post's again.
  const backIn = useCallback(
    (tab: string): boolean => {
      if (!openedNow.current.has(tab)) return false;
      const next = new Map(openedNow.current);
      next.delete(tab);
      openedNow.current = next;
      moveTo(tab, null);
      return true;
    },
    [moveTo],
  );
  // A new post's title, by its board's tab, until it's started.
  const [newTitles, setNewTitles] = useState<ReadonlyMap<string, string>>(new Map());
  // Going to a message: a newer ask, so whatever an older one was waiting
  // for won't land. Until the tab's server has said `ready` (a notification
  // tapped as Linger starts, #992) the tab is open but the landing waits: a
  // board can't be told from a room yet, and `ready` replaces any history
  // loaded before it. It goes once the server is ready, if the tab hasn't
  // moved since.
  const going = useMemo(() => goingTo(apis, setGoTo, missIn, openIn, movesOf), [apis, missIn, openIn, movesOf]);
  const waitingGo = useRef<{ tab: TabKey; id: MessageId; asked: number } | null>(null);
  const goToMessage = useCallback(
    (tab: TabKey, id: MessageId) => {
      const asked = moved(keyOf(tab));
      setMissed(null);
      coming.current = keyOf(tab) === shown.current ? null : keyOf(tab);
      if (serverState(tab.server).sessionId === null) waitingGo.current = { tab, id, asked };
      else going(tab, id, asked);
    },
    [going, moved],
  );
  useEffect(() => {
    const waiting = waitingGo.current;
    if (waiting === null || serverState(waiting.tab.server).sessionId === null) return;
    waitingGo.current = null;
    if (movesOf(keyOf(waiting.tab)) === waiting.asked) going(waiting.tab, waiting.id, waiting.asked);
  }, [servers, going, movesOf]);
  // Opened on a message: asked for before the conversation's first visit
  // below, so the room is opened once, at the message, rather than at its
  // newest page and then again around the message (#266).
  const wentFirst = useRef(false);
  useEffect(() => {
    if (wentFirst.current) return;
    wentFirst.current = true;
    if (firstMessage) goToMessage(firstMessage.tab, firstMessage.id);
  }, [firstMessage, goToMessage]);

  // Where your voice seat is, as a tab id, on whichever server has it.
  const voiceTab = useServersPick(voiceSeatOf);

  // With several servers every conversation says where it's from: a stripe
  // on its tab in the server's color, and its name in the header (MULTI-6).
  const infos = useServerInfos(apis);
  const several = apis.size > 1;
  const serverTag = useMemo(() => taggerOf(infos), [infos]);
  const tabItem = useMemo(() => tabItemsOf(servers, several, serverTag), [servers, several, serverTag]);

  // ------------------------------------------------------------------
  // The showing conversation.

  const api = active ? (apis.get(active.server) ?? null) : null;
  const state = active ? (servers[active.server] ?? null) : null;
  const roomId = active?.roomId ?? null;
  const room = state && roomId !== null ? conversationIn(state, roomId) : null;
  const paneId = active ? keyOf(active) : null;
  // A board (SPEC §4.21): its list of posts, New post, or one post open.
  const board = room?.kind === "board" ? room : null;
  const open = board && paneId !== null ? (opened.get(paneId) ?? null) : null;
  const postId = open !== null && open !== "new" ? open : null;
  // A missed jump's words, in the tab and the post (or list) it landed in;
  // showing another tab lets go of them (#1006).
  // Any tab shown after the ask settles it: the one asked for is showing
  // now, or the person went somewhere else first.
  useLayoutEffect(() => {
    shown.current = paneId;
    coming.current = null;
  }, [paneId]);
  useEffect(() => setMissed((held) => (held === null || held.tab === paneId ? held : null)), [paneId]);
  const missedHere =
    missed !== null && missed.tab === paneId && open !== "new" && missed.post === postId && missed.session === (state?.sessionId ?? null) ? MISSED_WORDS : null;
  // What's talked in: the tab, or on a board the post open in it.
  const talkId = active ? talkIdOf(active, open) : null;
  // A board archived, before or while a post was being written, takes no
  // new one: back to its list, which says so (SPEC §4.21). What was typed
  // stays under New post, as going back keeps it.
  const archivedNow = board !== null && board.archived_at !== null;
  useEffect(() => {
    if (archivedNow && open === "new" && paneId !== null) openIn(paneId, null);
  }, [archivedNow, open, paneId, openIn]);
  // On a board, a draft carried in waits for its post: into the box once
  // that post shows and takes replies, and let go if the tab leaves it
  // first, or it turns out gone, deleted or archived. It never shows in
  // another post's box, and isn't kept for one that never opened.
  const postRow = board !== null && state && postId !== null ? (state.postHeld[postId] ?? state.posts[board.id]?.rows.find((row) => row.id === postId)) : undefined;
  const postRefuses = postId !== null && (state?.postsGone[postId] === true || (postRow !== undefined && postRow.deleted_at !== null) || archivedNow);
  const seedLands = seed !== null && seed.post !== null && talkId === seed.conversation && postRow !== undefined && !postRefuses;
  useEffect(() => {
    if (seed === null || seed.post === null) return;
    if (opened.get(seed.tab) !== seed.post || (postId === seed.post && postRefuses)) setSeed(null);
  }, [seed, opened, postId, postRefuses]);
  const boxSeed = seed !== null && (seed.post === null || seedLands) ? seed : null;
  // Taken by the box, it's gone: sent words never come back with it.
  const onSeeded = useCallback((done: { conversation: string; text: string }) => setSeed((held) => (held === done ? null : held)), []);
  const newTitle = paneId !== null ? (newTitles.get(paneId) ?? "") : "";
  // Screens shared in its voice (#360): the one shown above it, Watch, Share.
  const screen = usePaneScreen({
    server: active?.server ?? null,
    api,
    state,
    // A board has no voice, so nothing is shared in it (SPEC §4.21).
    roomId: room && !board ? roomId : null,
    intend,
    screensOn: active ? infos[active.server]?.screens === true : false,
    soundOn: active ? infos[active.server]?.screenSound === true : false,
    shareBox,
  });

  // Watch pressed in the voice bar for a share here (#746): handed to the
  // conversation's own Watch once it shows and offers that share, which
  // starts it here, in the window showing the conversation. Asked of a share
  // that's gone, or not taken up in a few seconds, it lets go.
  const [watchAsk, setWatchAsk] = useState<{ tab: string; session: string; at: number } | null>(() =>
    firstWatch ? { tab: keyOf(firstWatch.tab), session: firstWatch.session, at: Date.now() } : null,
  );
  const watchShare = useCallback((tab: TabKey, session: string) => setWatchAsk({ tab: keyOf(tab), session, at: Date.now() }), []);
  useEffect(() => {
    if (watchAsk === null) return;
    if (Date.now() - watchAsk.at > WATCH_ASK_MS) {
      setWatchAsk(null);
      return;
    }
    if (watchAsk.tab !== paneId || screen === undefined) return;
    setWatchAsk(null);
    const watch = screen.watch;
    if (watch && watch.watching !== watchAsk.session && watch.sharers.some((one) => one.session === watchAsk.session)) watch.onWatch(watchAsk.session);
  }, [watchAsk, paneId, screen]);

  const roomLand = useLanding(api, board ? null : roomId, state);
  const postLand = usePostLanding(api, board ? board.id : null, postId, state);
  const land = board ? postLand : roomLand;
  const read = useReading(intend, active, state, land.ready, postId);

  // A post's history is kept under its id (lib/boards.ts); a board's list has none.
  const streamKey = board ? postId : roomId;
  const stream = state && streamKey !== null ? state.streams[streamKey] : undefined;
  const messages = stream?.messages ?? NO_MESSAGES;
  const pending = useMemo(() => stream?.pending.map((one) => one.message) ?? NO_MESSAGES, [stream?.pending]);
  const people = useMemo(() => (state ? new Map(state.users.map((user) => [user.id, user])) : NO_PEOPLE), [state?.users]);
  // Deleted accounts (#650), the same set until the list changes, as `blocked` is.
  const gone = useMemo(() => new Set(state?.deletedUsers ?? []), [state?.deletedUsers]);
  // The same set until the list changes, so the conversation and its rows,
  // which are drawn again only for what changed, aren't drawn again for it (#511).
  const blocked = useMemo(() => new Set(state?.blocked ?? []), [state?.blocked]);
  const talking = useMemo(() => (state ? talkingNow(state) : new Set<string>()), [state]);
  // Who an @ offers: only what it reads, so a message arriving doesn't
  // redraw the box.
  const mentionable = useMemo(
    () => (state && room ? mentionableIn(state, room) : NO_MENTIONS),
    [state?.users, state?.presence, state?.occupancy, state?.me, room],
  );
  const previews = useLinkPreviews(active?.server ?? "");
  // Messages' links on this server (#993): Copy link, and their cards, only
  // where the server answers them. Not known until the server has said.
  const messageLinks = active ? infos[active.server]?.messageLinks : false;
  const cards = useMemo(
    () =>
      active && messageLinks === true && state
        ? cardsOf(active.server, state.linked, { me: state.me?.id ?? null, users: state.users, conversations: [...state.rooms, ...state.dms, ...state.boards], blocked, gone })
        : undefined,
    [active?.server, messageLinks, state?.linked, state?.me, state?.users, state?.rooms, state?.dms, state?.boards, blocked, gone],
  );
  // A message's link to this server opens in the app (#993); any other link,
  // a message's link to another server included, in the browser.
  const openLink = useMemo(() => linkOpener(active?.server ?? null, api, infos, intend), [active?.server, api, infos, intend]);

  // What the conversation, its box and its messages do: made by functions
  // out here, so each holds only the sign-in and the room it's for (#534).
  const where: Where | null = board ? (postId === null ? null : { board: board.id, post: postId }) : roomId;
  const whereKey = where === null ? null : typeof where === "string" ? where : `${where.board}>${where.post}`;
  // Made again when where it points changes, `whereKey` saying it as a string.
  const inRoom = useMemo(() => roomCalls(api, where), [api, whereKey]);
  const onServer = useMemo(() => serverCalls(api, setKnocks, messageLinks), [api, messageLinks]);
  const { onNearStart, onNearEnd, onLetGo, onBackToNewest, setMotd, startPoll, onTyping } = inRoom;
  const { mediaUrl, save, remove, pin, vote, closeAsked, download, wantCards: wantCardsOnce, copyLink, knock, leaveGroup } = onServer;
  // Cards ask again (#993) when the connection changes, which drops every
  // ask still out, and when linked messages are forgotten (a fresh `ready`,
  // being added to a DM) or an answer was dropped with nothing in its place:
  // each is a new `wantCards`, which every row with a link calls again.
  // Whatever's already known is answered from what's kept, and only what
  // isn't is asked. Nothing else asks again: a card the server didn't answer
  // for waits for one of these, or to be drawn again (`lookUpLinked`).
  const connection = state === null ? "" : `${state.sessionId ?? ""} ${state.status.kind === "ready" ? "up" : "down"} ${state.linkedEpoch}`;
  const wantCards = useMemo(() => (urls: readonly string[]) => wantCardsOnce(urls), [wantCardsOnce, connection]);
  // The name that opened it gets the keyboard back when it closes.
  const cardOpener = useRef<HTMLElement | null>(null);
  const activeNow = useRef(active);
  activeNow.current = active;
  const openPerson = useCallback((user: User, anchor: { top: number; bottom: number; left: number }) => {
    const showing = activeNow.current;
    if (!showing) return;
    cardOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setCard({ server: showing.server, userId: user.id, anchor });
  }, []);
  const closeCard = useCallback(() => {
    setCard(null);
    if (cardOpener.current?.isConnected) cardOpener.current.focus();
  }, []);
  // Report to the host (T-1605): nobody to send one to when you're the host.
  const host = state ? hostName(state) : null;
  // It reaches co-hosts too, when there are any (#424).
  const cohosts = state ? reportsReachCohosts(state) : false;
  const report = useMemo(() => reportTo(api, host, cohosts), [api, host, cohosts]);
  // Reactions (#485): none in a room the host turned them off in, and none
  // for somebody who hid them on this computer. A DM is never off.
  const hideReactions = useHideReactions();
  // A server from before them would refuse all but twelve names (#485).
  const reactionsOff = state?.reactions !== true || (room !== null && room.kind !== "dm" && room.reactions_off === true);
  const custom = state?.emoji ?? NO_EMOJI;
  const serverName = active ? serverTag(active.server).name : "";
  const react = useMemo(() => (hideReactions || reactionsOff ? undefined : reactionsWith(api, custom, serverName)), [api, hideReactions, reactionsOff, custom, serverName]);
  const actions = useMemo(
    () => ({ save, remove, pin, openLink, copyLink, download, wantCards, openPerson, report, vote, closePoll: closeAsked, react }),
    [save, remove, pin, openLink, copyLink, download, wantCards, openPerson, report, vote, closeAsked, react],
  );

  // A room's message of the day (#464): `/motd` sets it, for the host or a
  // co-host; anybody else's box says who can. A DM has none.
  const isRoom = room?.kind === "room";
  const mayHost = state ? hostsHere(state.me) : false;
  const motdBox = useMemo(() => (isRoom ? { allowed: mayHost, set: setMotd } : undefined), [isRoom, mayHost, setMotd]);
  // `/poll` (#474): the host or a co-host asks the room; a DM has none.
  const pollBox = useMemo(() => (isRoom ? { allowed: mayHost, start: startPoll } : undefined), [isRoom, mayHost, startPoll]);
  // Its fold is kept on this device, so it's still folded after a restart;
  // bumped to draw a fold just made.
  const [foldings, setFoldings] = useState(0);
  const motdNow = isRoom ? (room?.motd ?? null) : null;
  const motdSetAt = motdNow?.set_at ?? null;
  const folded = useMemo(
    () => paneId !== null && motdSetAt !== null && motdFolded(draftStore(), paneId, motdSetAt),
    [paneId, motdSetAt, foldings],
  );
  const onFoldMotd = useMemo(() => motdFolder(paneId, motdSetAt, setFoldings), [paneId, motdSetAt]);

  // Where a send lands: a tab, or on a board, the post open in it, or the
  // post being started, which opens once it has (SPEC §4.21).
  const findTalk = useCallback((id: string) => talkOf(id, find), [find]);
  const onStarted = useCallback(
    (talk: TabKey, opening: Message) => {
      const tab = keyOf({ server: talk.server, roomId: talk.roomId });
      moveTo(tab, opening.id);
      setNewTitles((held) => {
        const next = new Map(held);
        next.delete(tab);
        return next;
      });
    },
    [moveTo],
  );
  const { files, onAttach, onRemoveFile, onRetryFile, onRestoreFiles, onSend: sendNow } = useFileDrafts(api, talkId, apis, findTalk, onStarted);
  const voiceMessage = useVoiceMessages(talkId, apis, findTalk);
  // New post: the title goes with the opening, as it is at each try.
  const titleNow = useRef(newTitle);
  titleNow.current = newTitle;
  const starting = open === "new";
  const onSend = useMemo(() => {
    const send = starting ? (submission: Submission) => sendNow({ ...submission, title: titleNow.current }) : sendNow;
    // Saying something here is moving on from a jump that missed (#1006).
    return (submission: Submission) => {
      setMissed((held) => (held !== null && held.tab === paneId ? null : held));
      return send(submission);
    };
  }, [starting, sendNow, paneId]);
  // The post's title, null once its opening is deleted, or undefined while
  // the post itself hasn't come, or when somebody you blocked started it:
  // then the box says nothing about it.
  const postNow = board && postId !== null && state ? postHead(state, board.id, postId, now) : null;
  const postTitle = postNow === null || postNow.blocked !== null ? undefined : postNow.title;
  const prompt = useMemo(
    () =>
      !board
        ? undefined
        : starting
          ? { whole: "Write the first message of the post", short: "First message" }
          : postTitle === undefined
            ? { whole: "Add a reply", short: "Add a reply" }
            : { whole: `Add to ${quotedTitle(postTitle)}`, short: "Add a reply" },
    [board, starting, postTitle],
  );
  const composer = useMemo(
    // On the phone the cursor goes in the box when it's tapped: putting it there
    // on opening raises the keyboard over half the conversation (SPEC §4.15).
    // Starting a post takes a title, so it has no voice message.
    () => ({
      files,
      onAttach,
      onRemoveFile,
      onRetryFile,
      onRestoreFiles,
      onSend,
      onTyping,
      focusRequest: onPhone() ? undefined : focusAsk,
      seed: boxSeed,
      onSeeded,
      onDraft,
      keep,
      clipboardImage: clipboardImageReader(),
      voiceMessage: starting ? undefined : voiceMessage,
      motd: motdBox,
      poll: pollBox,
      prompt,
    }),
    [files, onAttach, onRemoveFile, onRetryFile, onRestoreFiles, onSend, onTyping, focusAsk, boxSeed, onSeeded, onDraft, keep, voiceMessage, motdBox, pollBox, starting, prompt],
  );

  // A board's list of posts, asked for when it shows and this window
  // doesn't hold it: the first time, and after a fresh session let it go.
  const boardId = board?.id ?? null;
  const showingList = board !== null && open === null;
  const list = state && boardId !== null ? state.posts[boardId] : undefined;
  const listHeld = list !== undefined;
  useEffect(() => {
    if (api && boardId !== null && showingList && !listHeld) void openPosts(api, boardId);
  }, [api, boardId, showingList, listHeld]);
  const rows = useMemo(() => (list && state ? postRows(list.rows, state, now) : []), [list?.rows, state?.postRead, state?.blocked, state?.users, state?.deletedUsers, now]);
  // Looking at the list is what puts the board's row back to normal (SPEC §4.21).
  useBoardSeen(intend, active, showingList && list?.loaded === true, state);
  const onBoard = useMemo(() => boardCalls(api, boardId, paneId, moveTo, setNewTitles, messageLinks), [api, boardId, paneId, moveTo, messageLinks]);

  const { onJoin, onPickDevice, onMute, onDeafen, onLeave, onVolume } = useMemo(() => voiceCalls(active, intend, voiceControl), [active, intend, voiceControl]);
  // The host or a co-host takes somebody out of voice from their chip's card
  // (#423, #424), on the voice line as in the voice bar (#747).
  const onTakeOut = useMemo(() => (api && room && mayHost ? (user: string) => takeOutWith(api, room.id, user) : undefined), [api, room?.id, mayHost]);

  // The conversation's history as the pane draws it: a room's or a DM's, or
  // on a board, the post open in it.
  const inStream = {
    messages,
    pending,
    atStart: stream?.atStart ?? false,
    atEnd: stream?.atEnd ?? true,
    leftOff: state && streamKey !== null ? (state.leftOff[streamKey] ?? null) : null,
    sentAs: stream?.sentAs,
    land,
    now,
    previews,
    cards,
    mediaUrl,
    onNearStart,
    onNearEnd,
    onSeenNewest: read,
    onLetGo,
    onBackToNewest,
    goTo: goTo !== null && goTo.tab === paneId ? goTo.id : null,
    onWentTo,
  };

  const pane = ((): ChatPane | null => {
    if (!active || !state || !room || paneId === null) return null;
    if (board) {
      const head = postId === null ? null : postHead(state, board.id, postId, now);
      const deletedWhole = postId !== null && state.postsGone[postId] === true;
      const archived = board.archived_at !== null;
      // The host and the co-hosts delete a post with every reply in it (SPEC §4.21).
      const view: NonNullable<ChatPane["board"]> =
        open === null
          ? {
              view: "list",
              list: {
                name: board.name,
                rows,
                loaded: list?.loaded ?? false,
                end: list?.end ?? false,
                failed: list?.failed ?? false,
                onMore: onBoard.onMore,
                onRetry: onBoard.onRetry,
                onOpen: onBoard.onOpen,
                onNew: archived ? undefined : onBoard.onNew,
                archived: archived ? archivedLine(board.name) : null,
              },
            }
          : open === "new"
            ? { view: "new", board: board.name, title: newTitle, onTitle: onBoard.onTitle, onBack: onBoard.onBack }
            : {
                view: "post",
                head: {
                  board: board.name,
                  post: head,
                  gone: deletedWhole,
                  onBack: onBoard.onBack,
                  // An archived board is read, not changed (SPEC §4.21).
                  onPin: archived ? undefined : onBoard.pin(open),
                  onRetitle: archived ? undefined : onBoard.retitle(open),
                  onCopyLink: onBoard.copyLink(open),
                  onDeleteAll: mayHost ? onBoard.deleteAll(open) : undefined,
                },
                closed: deletedWhole
                  ? "This post was deleted, with every reply in it."
                  : head !== null && head.deleted
                    ? "This post was deleted. Its replies stay, and it takes no new ones."
                    : archived
                      ? archivedLine(board.name)
                      : null,
              };
      return {
        id: paneId,
        talk: talkId ?? undefined,
        // Deleted whole reads as deleted, as its header does, before anything
        // held of it. A post somebody you blocked started is never named by
        // its title, here or in the box and its panels.
        title:
          open === "new"
            ? `a new post on ${board.name}`
            : open === null
              ? board.name
              : deletedWhole
                ? quotedTitle(null)
                : head === null || head.blocked !== null
                  ? `a post on ${board.name}`
                  : quotedTitle(head.title),
        header: {
          kind: "board",
          name: board.name,
          topic: board.topic,
          people: peopleInRoom(state, board.id),
          server: several ? serverTag(active.server) : undefined,
          // Only on the list: inside a post, its header has the way back.
          onNewPost: open === null && !archived ? onBoard.onNew : undefined,
        },
        motd: null,
        // Boards have no voice: no Join, no strip, no line (SPEC §4.21).
        voice: null,
        people,
        gone,
        customEmoji: state.emoji,
        serverName: serverTag(active.server).name,
        me: state.me,
        blocked,
        speaking: talking,
        // Somebody writing a reply shows as typing in that post (SPEC §4.21).
        typing: (moment: number) =>
          postId === null ? { people: [], until: null } : { people: typingIn(state, postId, moment), until: typingRunsOut(state, postId, moment) },
        mentionable,
        stream: inStream,
        actions,
        composer,
        board: view,
        missed: missedHere,
      };
    }
    const dm = room.kind === "dm";
    const others = dm ? dmPeople(state, room) : [];
    const [only] = others;
    // A one-to-one DM is its person; a group somebody left is a group
    // however few are left in it (#565), with no Knock and no card.
    const single = others.length === 1 && only && room.someone_left !== true ? only : null;
    const header: ChatPane["header"] = dm
      ? {
          kind: "dm",
          label: dmLabel(room, state.users, state.me?.id ?? null, gone),
          people: others,
          knock: single
            ? {
                onKnock: () => knock(single.user),
                phase: knocks.get(single.user.id)?.phase ?? "idle",
                problem: knocks.get(single.user.id)?.problem ?? null,
                // Offline, Knock stays in the header, greyed out, and says why (#288).
                unavailable: single.state === "offline" ? knockOfflineLine(single.user.display_name) : undefined,
              }
            : undefined,
          server: several ? serverTag(active.server) : undefined,
          // Beside the list, a one-to-one DM's header is their card (#351).
          person: single ? { note: personRow(state, single.user.id, now)?.note ?? "" } : undefined,
          // A group can be left, from its ⋯ (#565).
          group: canLeave(room),
          leave: canLeave(room) ? { last: lastOneIn(room, state.me?.id ?? null), onLeave: () => leaveGroup(room.id) } : undefined,
        }
      : { kind: "room", name: room.name, topic: room.topic, people: peopleInRoom(state, room.id), server: several ? serverTag(active.server) : undefined };
    return {
      id: paneId,
      header,
      missed: missedHere,
      motd: motdNow ? { motd: motdNow, folded, onFold: onFoldMotd } : null,
      voice: {
        strip: friendsFirst(state, voiceStrip(paneId, voiceHere(state, room.id), state.me?.id ?? null, voiceTab, infos[active.server]?.voice !== false)),
        onJoin,
        onPickDevice,
        mics: micsHere(state, room.id),
        controls:
          state.myVoice?.roomId === room.id
            ? { muted: state.myVoice.muted, deafened: state.myVoice.deafened, onMute, onDeafen, onLeave }
            : undefined,
        // Each person's volume from their chip (#747), only where you're in
        // voice: it's how loud they play for you.
        volume:
          state.myVoice?.roomId === room.id
            ? { where: voiceWhere(state, room.id), of: volumesHere(state, room.id), onVolume, ...(onTakeOut ? { onTakeOut } : {}) }
            : undefined,
        // The last try at starting voice here failed (#261): the strip says why.
        failed:
          state.voiceFailed?.roomId === room.id
            ? {
                ...voiceStartProblem(state.voiceFailed.problem, onWindows(), state.voiceFailed.devices, onPhone()),
                detail: state.voiceFailed.problem,
              }
            : undefined,
        // The host took us out of voice here (#423): the strip says so.
        out: state.voiceOut?.roomId === room.id && state.myVoice?.roomId !== room.id ? state.voiceOut.why : undefined,
      },
      screen,
      people,
      gone,
      customEmoji: state.emoji,
      serverName: serverTag(active.server).name,
      me: state.me,
      blocked,
      speaking: talking,
      // The typing line asks again when somebody's "is typing" runs out (#511).
      typing: (moment: number) => ({ people: typingIn(state, room.id, moment), until: typingRunsOut(state, room.id, moment) }),
      mentionable,
      stream: inStream,
      actions,
      composer,
    };
  })();

  const cardState = card ? servers[card.server] : undefined;
  const cardRow = card && cardState ? personRow(cardState, card.userId, now) : null;
  const messageFromCard = async (server: string, user: User) => {
    const cardApi = apis.get(server);
    if (!cardApi) return;
    try {
      // The server finds the DM you already have, or makes it (SPEC §4.13).
      const dm = await cardApi.openDm([user.id]);
      noteDm(server, dm);
      setCard(null);
      show(server, dm.id);
    } catch (error: unknown) {
      console.error("could not open a DM", error);
    }
  };

  const cardView =
    card && cardRow ? (
      <PersonCard
        key={`${card.server} ${card.userId}`}
        user={cardRow.user}
        state={cardRow.state}
        note={cardRow.note}
        anchor={card.anchor}
        onClose={closeCard}
        {...(cardRow.user.id === cardState?.me?.id
          ? {
              // Your own card (#271): Settings → Profile, through the list
              // window, for who you are on this conversation's server (#719).
              onEditProfile: () => {
                closeCard();
                void intend({ kind: "settings", section: "profile", server: card.server }).catch(() => undefined);
              },
            }
          : {
              onMessage: () => void messageFromCard(card.server, cardRow.user),
              onKnock: () => {
                const cardApi = apis.get(card.server);
                return cardApi ? knockOn(cardApi, cardRow.user.id) : Promise.resolve({ ok: false, problem: "You're not signed in to that server any more." });
              },
              safety: (() => {
                const cardApi = apis.get(card.server);
                return cardApi && cardState ? cardSafety(cardApi, cardState, cardRow.user) : undefined;
              })(),
            })}
      />
    ) : null;

  // On a board, the post open in the showing tab: what the window reports
  // it shows, so a message there stays quiet and one elsewhere doesn't.
  return { pane, card: cardView, servers, several, serverTag, tabItem, goToMessage, watchShare, askFocus, seedDraft, showPost, forgetPost, draftOf, postOf, postShown: postId, backIn };
}

// The pane's functions are made by the functions below, never inside the
// hook (#534). A function made inside a component keeps everything that
// drawing could see alive for as long as it's kept: a kept callback made
// when the room changed held that drawing, whose own kept callbacks held
// older ones, and switching rooms left a chain of them behind, about 6 KB a
// switch, for as long as the window was open. Made out here, each holds
// only what it's handed.

/**
 * Go to a message in a conversation once it's in reach (CONV-17). On a
 * board, that's in its post (SPEC §4.21: a search hit, a Media item or a
 * notification "opens it at that message"): the post is found from the
 * message, held or asked for, then opened around it in the board's tab.
 * Each step after a wait goes on only if the tab hasn't moved since this was
 * asked for (`asked`, `movesOf`): not by the person, and not by a newer ask
 * (#992 review). A late answer never takes anybody somewhere they'd left.
 *
 * A message whose history couldn't be loaded (the connection, or a server
 * that couldn't answer) lands at the newest, or on a board at its list, and
 * says so there (`missIn`, #1006) as soon as that's known, as long as the
 * tab hasn't moved, the tab is the one showing or about to show, and the
 * session is the one the read was asked in (`tell`). Should the newest
 * page hold it after all, the jump reaches it and that's let go of
 * (`onWentTo`).
 * A message that isn't on the board it was asked for is left alone: it was
 * loaded, just not there.
 */
function goingTo(
  apis: ReadonlyMap<string, AuthedApi>,
  setGoTo: (to: { tab: string; id: MessageId }) => void,
  missIn: (missed: Missed) => void,
  openIn: (tab: string, post: MessageId | "new" | null) => void,
  movesOf: (tab: string) => number,
): (tab: TabKey, id: MessageId, asked: number) => void {
  return (tab, id, asked) => {
    const api = apis.get(tab.server);
    if (!api) return;
    const key = keyOf(tab);
    const state = serverState(tab.server);
    const still = () => movesOf(key) === asked;
    // A miss is told only in the session its read was asked in: a fresh
    // `ready` since loads the conversation again, and a sign-in gone has
    // nobody to tell.
    const session = state.sessionId;
    const tell = (post: MessageId | null, askedIn: string | null = session) => {
      if (askedIn !== null && still() && serverState(tab.server).sessionId === askedIn) missIn({ tab: key, post, session: askedIn });
    };
    if (!state.boards.some((board) => board.id === tab.roomId)) {
      const held = state.streams[tab.roomId];
      if (held?.messages.some((one) => one.id === id)) {
        setGoTo({ tab: key, id });
        return;
      }
      void openAround(api, tab.roomId, id, () => tell(null)).then(() => {
        if (still()) setGoTo({ tab: key, id });
      });
      return;
    }
    const land = (message: Message) => {
      const post = postOf(message);
      if (post === null || message.room_id !== tab.roomId) return;
      // Opened around the message before the post shows, always, so the
      // post's own opening waits for this one rather than starting over
      // around your place in it (`usePostLanding`). Its read is asked in
      // the session it's in now, which a slow lookup may have outlasted.
      const askedIn = serverState(tab.server).sessionId;
      void openAround(api, { board: tab.roomId, post }, id, () => tell(post, askedIn)).then(() => {
        if (still()) setGoTo({ tab: key, id });
      });
      openIn(key, post);
    };
    // Held, it lands at once, as its tab opens (the tab may not be drawn yet).
    const held = Object.values(state.streams).flatMap((stream) => stream.messages).find((one) => one.id === id);
    if (held) {
      land(held);
      return;
    }
    void api.message(id, true).then(
      (message) => {
        if (still()) land(message);
      },
      // Gone, not one this person can see, or no answer: the board's list,
      // as it is, and that the message couldn't be loaded (`tell`).
      () => {
        if (!still()) return;
        openIn(key, null);
        tell(null);
      },
    );
  };
}

/**
 * Messages' links on the pane's server as cards (#993), from what the server
 * answered (`GatewayState.linked`). A link to anywhere else is any link.
 */
function cardsOf(server: string, linked: Readonly<Record<MessageId, Linked>>, place: Parameters<typeof linkedCardWords>[1]): MessageCards {
  const here = originOf(server);
  // A reply's card names its post from the post's opening, held here too (#991).
  const withOpenings = { ...place, linked };
  return (url) => {
    const link = readMessageLink(url);
    if (link === null || link.origin !== here) return undefined;
    return linkedCardWords(linked[link.id], withOpenings, linkHostOf(url));
  };
}

/**
 * A link clicked in a message (#993). A message's link to the server it's
 * shown on opens the conversation at the message, wherever conversations
 * open; one it can't open says why, on the message. Any other link goes to
 * the browser, as it always has, a message's link to another server included.
 */
function linkOpener(server: string | null, api: AuthedApi | null, infos: Readonly<Record<string, ServerTagInfo>>, intend: PaneHost["intend"]): (href: string) => void | Promise<void> {
  if (server === null || api === null) return (href) => followLink(href, null, () => undefined);
  const at: LinkServer = { api, name: infos[server]?.name ?? hostOf(server), messageLinks: infos[server]?.messageLinks };
  return (href) => followLink(href, at, (roomId, messageId, conversation) => intend({ kind: "open", server, roomId, conversation, messageId }));
}

/**
 * Where a jump that couldn't reach its message landed (#1006): its tab, and
 * on a board the post it opened, or null for a room or the board's list.
 */
interface Missed {
  tab: string;
  post: MessageId | null;
  /** The server's session it missed in: a fresh `ready` loads the room again, and lets it go. */
  session: string | null;
}

/** What a jump that couldn't reach its message says where it lands (#1006). */
export const MISSED_WORDS = "Couldn't load that message.";

/** What an archived board says where it would take something new (SPEC §4.21). */
function archivedLine(name: string): string {
  return `${name} is archived. Its posts can be read, and it takes no new ones or replies.`;
}

/** A draft come with a conversation from another window: on a board, with the post it was written in. */
export interface Seed {
  /** The tab's id. */
  conversation: string;
  text: string;
  post?: MessageId | null;
}

/** A carried draft as the pane holds it: on a board, for the box of the post it came with, in its tab. */
interface HeldSeed {
  conversation: string;
  text: string;
  tab: string;
  post: MessageId | null;
}

/** The box's seed: a post's draft keyed to that post (`talkIdOf`), anything else to its conversation. Nothing typed, nothing to seed. */
function seedFor(carried: Seed | null): HeldSeed | null {
  if (carried === null || carried.text.trim() === "") return null;
  const post = carried.post ?? null;
  return { conversation: post === null ? carried.conversation : `${carried.conversation}>${post}`, text: carried.text, tab: carried.conversation, post };
}

/** A server's name and color, as its tab and header show them (MULTI-6). */
function taggerOf(infos: Readonly<Record<string, ServerTagInfo>>): (server: string) => { name: string; color: string } {
  return (server) => ({ name: infos[server]?.name ?? hostOf(server), color: infos[server]?.accent ?? "slate" });
}

/** A conversation's tab, as the tab row draws it, or null for one that isn't there (yet). */
function tabItemsOf(
  servers: Readonly<Record<string, GatewayState>>,
  several: boolean,
  serverTag: (server: string) => { name: string; color: string },
): (tab: TabKey, showing: boolean) => TabItem | null {
  return (tab, showing) => {
    const state = servers[tab.server];
    const model = state ? tabModel(tab, state, showing, talkingNow(state)) : null;
    if (!model) return null;
    return {
      id: model.id,
      title: model.title,
      label: several ? `${model.label}, ${serverTag(tab.server).name}` : model.label,
      stripe: several ? serverTag(tab.server).color : undefined,
      lead:
        model.lead === null
          ? undefined
          : model.lead.kind === "room"
            ? { kind: "room" }
            : model.lead.kind === "board"
              ? { kind: "icon", icon: "book" }
              : { kind: "person", person: markerOf(model.lead.user, model.lead.state) },
      fresh: model.fresh,
      lit: model.lit,
      voice: model.voice ?? undefined,
      speaking: model.speaking,
      closable: true,
    };
  };
}

/**
 * What the showing conversation does with its room, or on a board with the
 * post open in it: its history, its message of the day, a poll, typing.
 */
function roomCalls(api: AuthedApi | null, where: Where | null) {
  const roomId = typeof where === "string" ? where : null;
  const connected = (): { api: AuthedApi; roomId: RoomId } => {
    if (!api || roomId === null) throw new Error("This conversation isn't connected.");
    return { api, roomId };
  };
  return {
    onNearStart: () => {
      if (api && where !== null) void loadOlder(api, where);
    },
    onNearEnd: () => {
      if (api && where !== null) void loadNewer(api, where);
    },
    onLetGo: (first: MessageId, last: MessageId) => {
      if (api && where !== null) trimHistory(api.baseUrl, keyOfWhere(where), first, last);
    },
    onBackToNewest: () => {
      if (api && where !== null) void leaveWindow(api, where);
    },
    // A room's message of the day (#464): `/motd` sets it, for the host or a co-host.
    setMotd: async (text: string) => {
      const here = connected();
      await here.api
        .updateRoom(here.roomId, { name: null, topic: null, position: null, motd: text })
        .then(() => undefined)
        .catch(rethrowInWords("Couldn't set the message of the day."));
    },
    // `/poll` (#474): the host or a co-host asks the room.
    startPoll: async (request: CreatePollRequest) => {
      const here = connected();
      await askPoll(here.api, here.roomId, request).catch(rethrowInWords("Couldn't post the poll."));
    },
    onTyping: () => {
      if (api && where !== null) startedTyping(api, where);
    },
  };
}

/**
 * What a board's list and the post open in it do (SPEC §4.21): paging the
 * list, opening a post and going back, New post, and the post's own menu:
 * its pin, its title, its link, and deleting it with every reply.
 */
function boardCalls(
  api: AuthedApi | null,
  board: RoomId | null,
  tab: string | null,
  /** The person's moves in the tab (`moveTo`). */
  moveTo: (tab: string, post: MessageId | "new" | null) => void,
  setNewTitles: Dispatch<SetStateAction<ReadonlyMap<string, string>>>,
  messageLinks: boolean | undefined,
) {
  const connected = (): { api: AuthedApi; board: RoomId } => {
    if (!api || board === null) throw new Error("This board isn't connected.");
    return { api, board };
  };
  return {
    onMore: () => {
      if (api && board !== null) void loadMorePosts(api, board);
    },
    onRetry: () => {
      if (api && board !== null) void openPosts(api, board);
    },
    onOpen: (post: MessageId) => {
      if (tab !== null) moveTo(tab, post);
    },
    onNew: () => {
      if (tab !== null) moveTo(tab, "new");
    },
    onBack: () => {
      if (tab !== null) moveTo(tab, null);
    },
    onTitle: (title: string) => {
      if (tab !== null) setNewTitles((held) => new Map(held).set(tab, title));
    },
    pin: (post: MessageId) => async (pinned: boolean) => {
      await pinPost(connected().api, post, pinned).catch(rethrowInWords(pinned ? "Couldn't pin the post." : "Couldn't take the pin off."));
    },
    retitle: (post: MessageId) => async (title: string) => {
      await editTitle(connected().api, post, title).catch(rethrowInWords("Couldn't change the title."));
    },
    copyLink: (post: MessageId) =>
      messageLinks === true
        ? async () => {
            // A post's link is its opening message's (SPEC §4.21, #993).
            if (!(await copyText(messageLinkOf(connected().api.baseUrl, post)))) throw new Error("Couldn't copy the link.");
          }
        : undefined,
    deleteAll: (post: MessageId) => async (): Promise<string | null> => {
      const here = connected();
      const problem = await said(deletePost(here.api, here.board, post), "Couldn't delete the post.");
      // Gone for everybody: back to the board, where there's nothing in its place.
      if (problem === null && tab !== null) moveTo(tab, null);
      return problem;
    },
  };
}

/** What the showing conversation's server does with a message, a knock from a DM's header, or leaving a group. */
function serverCalls(api: AuthedApi | null, setKnocks: Dispatch<SetStateAction<ReadonlyMap<string, HeaderKnockNow>>>, messageLinks: boolean | undefined) {
  const connected = (): AuthedApi => {
    if (!api) throw new Error("This conversation isn't connected.");
    return api;
  };
  const mediaUrl = (path: string) => (api ? absoluteUrl(api.baseUrl, path) : path);
  return {
    mediaUrl,
    save: async (message: Message, body: string) => {
      await editMessage(connected(), message, body).catch(rethrowInWords("Couldn't save the edit."));
    },
    remove: async (message: Message) => {
      await deleteMessage(connected(), message).catch(rethrowInWords("Couldn't delete it."));
    },
    pin: async (message: Message, pinned: boolean) => {
      await pinMessage(connected(), message, pinned).catch(rethrowInWords(pinned ? "Couldn't pin it." : "Couldn't take the pin off."));
    },
    // A poll's votes and its close (#474): only whoever asked is offered Close.
    vote: async (message: Message, choices: number[]) => {
      await votePoll(connected(), message, choices).catch(rethrowInWords("Couldn't vote. Try again."));
    },
    closeAsked: async (message: Message) => {
      await closePoll(connected(), message).catch(rethrowInWords("Couldn't close the poll. Try again."));
    },
    // The browser, or on an iPhone the share sheet (#703).
    download: (file: Attachment) => downloadFile(mediaUrl(file.url), file.filename),
    // A message's link to this server is asked about as a message, never as
    // a page (#993, PROTOCOL §6), and not at all until the server has said
    // whether it answers them; every other link, for its card.
    wantCards: (urls: readonly string[]) => {
      if (!api) return;
      const here = originOf(api.baseUrl);
      const pages: string[] = [];
      for (const url of urls) {
        const link = readMessageLink(url);
        if (link === null || link.origin !== here || messageLinks === false) pages.push(url);
        else if (messageLinks === true) void lookUpLinked(api, link.id);
      }
      if (pages.length > 0) wantPreviews(api, pages);
    },
    // Copy link (#993): the message's address on the server, built from the
    // address this app signed in with, as an invite's is.
    copyLink: messageLinks === true
      ? async (message: Message) => {
          if (!(await copyText(messageLinkOf(connected().baseUrl, message.id)))) throw new Error("Couldn't copy the link.");
        }
      : undefined,
    knock: (user: User) => {
      if (!api) return;
      // Each step replaces the last, and a step's timer clears only itself,
      // so an old timer never ends a newer knock early.
      const step = (now: HeaderKnockNow, forMs?: number) => {
        setKnocks((held) => new Map(held).set(user.id, now));
        if (forMs === undefined) return;
        window.setTimeout(
          () =>
            setKnocks((held) => {
              if (held.get(user.id) !== now) return held;
              const next = new Map(held);
              next.delete(user.id);
              return next;
            }),
          forMs,
        );
      };
      step({ phase: "knocking" });
      // "Knocked" only once the server has taken it: a refused knock (three
      // an hour, SPEC §4.9) never says it, and says why instead (#288).
      void knockOn(api, user.id).then((result) =>
        result.ok ? step({ phase: "knocked" }, KNOCKED_MS) : step({ phase: "idle", problem: result.problem }, REFUSED_MS),
      );
    },
    // Leaving a group from its header (#565). The server tells every window
    // it's gone, and this tab or window goes with it.
    leaveGroup: (roomId: RoomId): Promise<string | null> =>
      api ? said(api.leaveDm(roomId), "Couldn't leave the group.") : Promise.resolve("You're not signed in to that server any more."),
  };
}

/** Report to the host (T-1605): nobody to send one to when you're the host. It reaches co-hosts too, when there are any (#424). */
function reportTo(api: AuthedApi | null, host: string | null, cohosts: boolean) {
  if (!api || host === null) return undefined;
  return {
    host,
    cohosts,
    send: (message: Message, note: string | null) =>
      said(sendReport(api, note === null ? { message_id: message.id } : { message_id: message.id, note }), "Couldn't send the report."),
  };
}

/** Reactions (#485), on a server that takes them. */
function reactionsWith(api: AuthedApi | null, custom: readonly CustomEmoji[], serverName: string): ReactionKit | undefined {
  if (!api) return undefined;
  return {
    toggle: (message: Message, key: string, on: boolean) =>
      reactTo(api, message, key, on).catch(rethrowInWords(on ? "Couldn't add your reaction. Try again." : "Couldn't take your reaction back. Try again.")),
    custom,
    byId: new Map(custom.map((one) => [one.id, one])),
    serverName,
  };
}

/** A room's message of the day folded or opened (#464), kept on this device so it's still so after a restart. */
function motdFolder(paneId: string | null, motdSetAt: number | null, setFoldings: Dispatch<SetStateAction<number>>): (fold: boolean) => void {
  return (fold) => {
    if (paneId === null || motdSetAt === null) return;
    foldMotd(draftStore(), paneId, motdSetAt, fold);
    setFoldings((count) => count + 1);
  };
}

/** The voice line's Join, and your controls once you're in. */
function voiceCalls(active: TabKey | null, intend: PaneHost["intend"], voiceControl: (press: VoiceControlQuestion) => void) {
  return {
    onJoin: () => {
      if (active) void intend({ kind: "voice.join", server: active.server, roomId: active.roomId }).catch(() => undefined);
    },
    // A system default that wouldn't open is fixed by picking a device by name (#273).
    onPickDevice: () => void intend({ kind: "settings", section: "sound" }).catch(() => undefined),
    // Your voice controls in the room you're in voice in (#216): the list
    // window owns the seat and makes the change.
    onMute: (muted: boolean) => voiceControl({ control: "mute", on: muted }),
    onDeafen: (deafened: boolean) => voiceControl({ control: "deafen", on: deafened }),
    onLeave: () => voiceControl({ control: "leave" }),
    // How loud somebody plays for you, from their chip (#747): the list
    // window runs voice, so it plays it, and keeps it on this computer.
    onVolume: (user: string, volume: number) => {
      if (active) void intend({ kind: "voice.volume", server: active.server, user, volume }).catch(() => undefined);
    },
  };
}

/** A window of its own asks the list window, and plays the sound it answers with (#241). */
function askTheList(press: VoiceControlQuestion): void {
  void pressVoiceControl(tauriBus(), press);
}

/** A store or network failure, as a sentence for the message it was about. */
const NO_EMOJI: readonly CustomEmoji[] = [];

function rethrowInWords(fallback: string): (error: unknown) => never {
  return (error: unknown) => {
    throw new Error(error instanceof ApiError || error instanceof TransportError ? error.message : fallback);
  };
}

/**
 * A voice room you aren't in shows the people you talk to first (#197):
 * who's talking there isn't known until you join, and a friend in a crowd
 * of fifty is the reason to. In your own room the strip seats who just
 * talked instead (VoiceStrip).
 */
function friendsFirst(state: GatewayState, strip: VoiceStripModel): VoiceStripModel {
  return strip.kind === "others" ? { ...strip, people: talkingFirstIds(state, strip.people) } : strip;
}
