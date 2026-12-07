import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MessageId } from "../../../generated/MessageId";
import type { RoomId } from "../../../generated/RoomId";
import type { AuthedApi } from "../../../lib/api";
import { postIsNew } from "../../../lib/boards";
import {
  enterPost,
  enterRoom,
  type GatewayState,
  leaveWindow,
  lookUpPost,
  notePostRead,
  onStateChange,
  openAround,
  openRoom,
  releaseOtherRooms,
  serverState,
} from "../../../lib/gateway";
import { openingAt } from "../../core/chat/conversation";
import type { Following } from "../../core/mirror";
import { keyOf, type TabKey } from "../../core/tabs";

/**
 * Walking into a conversation:
 * pin the "you left off here" line, let go of other rooms' scrollback (#173),
 * and load the history around where you left off, or the newest. Once per
 * visit, after the read positions are in; again after a reconnect, which may
 * have made the loaded history stale.
 *
 * A room that is already being opened when the visit starts is not opened
 * again. That is a search hit or a media tile opening its room at the
 * message (ChatWindow's `goToMessage`, just before the tab shows), or the
 * last visit's first page still on its way. Opening it a second time would
 * start the room over, and the store drops a page asked for before that
 * (#266), so the visit waits for the opening already on its way instead.
 *
 * Nor is a room whose history a jump landed in after it couldn't reach its
 * message (`RoomStream.missed`, #1006): leaving it after it's shown lets go
 * of that, so one still marked is a jump's landing not yet seen. It's shown
 * as it is, saying so, rather than opened afresh at your place. Its newest
 * page asked for again (it gave up) or joined back to the live end keeps
 * saying so too.
 */
export function useLanding(api: AuthedApi | null, roomId: RoomId | null, state: GatewayState | null): { ready: boolean; at: "left-off" | "end" } {
  const readLoaded = state?.readLoaded ?? false;
  const sessionId = state?.sessionId ?? null;
  const key = api && roomId !== null ? `${api.baseUrl}#${roomId}` : "";
  const [land, setLand] = useState<{ key: string; ready: boolean; at: "left-off" | "end" }>({ key: "", ready: false, at: "end" });

  useEffect(() => {
    if (!api || roomId === null || !readLoaded) return;
    const server = api.baseUrl;
    const here = `${server}#${roomId}`;
    let alive = true;
    let stopWaiting = (): void => undefined;
    const current = serverState(server);
    const stream = current.streams[roomId];
    const missed = stream !== undefined && stream.missed !== null;
    const target = missed ? null : openingAt(current, roomId);
    enterRoom(server, roomId);
    releaseOtherRooms(server, roomId);
    const at = target === null ? "end" : "left-off";
    setLand({ key: here, ready: false, at });
    const landed = () => {
      if (alive) setLand({ key: here, ready: true, at });
    };
    if (stream && stream.loading && stream.messages.length === 0) {
      stopWaiting = whenOpened(server, roomId, landed);
    } else {
      void (async () => {
        if (target !== null) await openAround(api, roomId, target);
        else if (stream && !stream.atEnd) await leaveWindow(api, roomId, stream.missed);
        else await openRoom(api, roomId);
        landed();
      })();
    }
    return () => {
      alive = false;
      stopWaiting();
    };
  }, [api, roomId, readLoaded, sessionId]);

  const ready = land.key === key && land.ready;
  const at = land.key === key ? land.at : "end";
  // One object per change, so the conversation isn't redrawn by every update to the store.
  return useMemo(() => ({ ready, at }), [ready, at]);
}

/**
 * Walking into a post on a board (SPEC §4.21): the post as it is now, with
 * your place in it, then its history. A post with something new in it opens
 * on "you left off here" at your place; any other at its top, its opening
 * first. Once per visit to the post, and again after a reconnect.
 *
 * As for a room, a post already being opened when the visit starts (a search
 * hit or a Media item opening it at a message) isn't opened again: the visit
 * waits for that opening instead. Nor is a post a jump landed in after it
 * couldn't reach its message, not yet seen (`useLanding`, #1006).
 */
export function usePostLanding(
  api: AuthedApi | null,
  board: RoomId | null,
  post: MessageId | null,
  state: GatewayState | null,
): { ready: boolean; at: "left-off" | "start" } {
  const sessionId = state?.sessionId ?? null;
  const key = api && board !== null && post !== null ? `${api.baseUrl}#${board}>${post}` : "";
  const [land, setLand] = useState<{ key: string; ready: boolean; at: "left-off" | "start" }>({ key: "", ready: false, at: "start" });

  useEffect(() => {
    if (!api || board === null || post === null) return;
    const server = api.baseUrl;
    const here = `${server}#${board}>${post}`;
    let alive = true;
    let stopWaiting = (): void => undefined;
    setLand({ key: here, ready: false, at: "start" });
    releaseOtherRooms(server, post);
    const held = serverState(server).streams[post];
    if (held && held.loading && held.messages.length === 0) {
      // Its header still needs the post itself: opened from a search hit, a
      // Media item, a banner or a link, the board's list may not hold its row.
      void lookUpPost(api, board, post);
      stopWaiting = whenOpened(server, post, () => {
        if (alive) setLand({ key: here, ready: true, at: "start" });
      });
    } else if (held && held.missed !== null) {
      // A jump's landing not yet seen, shown as the jump left it, saying so.
      // What its history needs is decided now, from what's held, and never
      // after a wait: anything may open the post meanwhile (another jump in
      // it), and that opening is yours. A newest page that gave up is asked
      // for again, and one let go of at its newer end joins the live end
      // again, both still saying so. Then, as on any visit, your place is
      // pinned once the post's own answer has it, and only then is it ready.
      const missed = held.missed;
      if (!held.loading && !held.loaded) void openRoom(api, { board, post }, missed);
      else if (!held.loading && !held.atEnd) void leaveWindow(api, { board, post }, missed);
      void (async () => {
        await lookUpPost(api, board, post);
        if (!alive) return;
        enterPost(server, post);
        // Let go of meanwhile (the side pane letting go of rooms it's done
        // with), it's opened again: nothing else is held to replace.
        if (serverState(server).streams[post] === undefined) void openRoom(api, { board, post }, missed);
        stopWaiting = whenOpened(server, post, () => {
          if (alive) setLand({ key: here, ready: true, at: "start" });
        });
      })();
    } else {
      void (async () => {
        const now = await lookUpPost(api, board, post);
        if (!alive) return;
        const current = serverState(server);
        const place = current.postRead[post];
        const fresh = now !== null && place !== undefined && place !== null && postIsNew(now, place, current.blocked);
        enterPost(server, post);
        const at = fresh ? "left-off" : "start";
        // The window around your place, or around the opening, which is the
        // post's oldest message: its top, with the start of it held.
        await openAround(api, { board, post }, fresh && place ? place : post);
        if (alive) setLand({ key: here, ready: true, at });
      })();
    }
    return () => {
      alive = false;
      stopWaiting();
    };
  }, [api, board, post, sessionId]);

  const ready = land.key === key && land.ready;
  const at = land.key === key ? land.at : "start";
  return useMemo(() => ({ ready, at }), [ready, at]);
}

/**
 * A board's own place moves only while its list of posts is on screen, in
 * a window you're looking at (SPEC §4.21, PROTOCOL §4): that's where the
 * posts still new are bold. Opening one post from elsewhere leaves the
 * board's row bold, for news on another. The owner keeps read positions,
 * so this asks it, as reading a room does.
 */
export function useBoardSeen(intend: Following["intend"], active: TabKey | null, showing: boolean, state: GatewayState | null): void {
  const board = active?.roomId ?? null;
  const newest = board !== null && state ? state.newest[board] : undefined;
  const read = board !== null && state ? state.read[board] : undefined;
  const behind = newest !== undefined && (read === undefined || read < newest);
  const server = active?.server ?? null;
  useEffect(() => {
    if (!showing || !behind || server === null || board === null || newest === undefined) return;
    const mark = () => {
      if (!document.hasFocus() || document.visibilityState !== "visible") return;
      void intend({ kind: "read", server, roomId: board, messageId: newest }).catch(() => undefined);
    };
    mark();
    window.addEventListener("focus", mark);
    document.addEventListener("visibilitychange", mark);
    return () => {
      window.removeEventListener("focus", mark);
      document.removeEventListener("visibilitychange", mark);
    };
  }, [showing, behind, server, board, newest, intend]);
}

/**
 * Call `landed` once the room's opening on its way has come back, or the room
 * has been let go of. Answers how to stop waiting.
 */
function whenOpened(server: string, roomId: RoomId, landed: () => void): () => void {
  let stop = (): void => undefined;
  const check = () => {
    const stream = serverState(server).streams[roomId];
    if (stream !== undefined && stream.loading) return;
    stop();
    landed();
  };
  stop = onStateChange(check);
  check();
  return stop;
}

/**
 * You have read what you can see: the newest message is on screen, the
 * conversation is at its end, and this window has your attention. A
 * conversation open on a second screen while you type elsewhere hasn't been
 * read, and marking it would eat the line that says where you stopped. The
 * owner keeps read positions, so this asks it (core/share.ts, "read").
 */
export function useReading(
  intend: Following["intend"],
  active: TabKey | null,
  state: GatewayState | null,
  landed: boolean,
  post: MessageId | null = null,
): (id: MessageId) => void {
  const seen = useRef<{ tab: string; id: MessageId } | null>(null);
  // What was last asked for, so the owner hears each position once.
  const asked = useRef<{ tab: string; id: MessageId } | null>(null);
  const atEnd = active && state ? (state.streams[post ?? active.roomId]?.atEnd ?? false) : false;
  const tab = active ? `${keyOf(active)}${post === null ? "" : `>${post}`}` : "";

  const mark = useCallback(() => {
    const newest = seen.current;
    if (!active || !newest || newest.tab !== tab || !landed || !atEnd) return;
    if (!document.hasFocus() || document.visibilityState !== "visible") return;
    if (asked.current?.tab === tab && asked.current.id === newest.id) return;
    asked.current = newest;
    // A post on a board is your place in that post (SPEC §4.21): moved here
    // at once, so it isn't bold when you go back to the board's list, and
    // told to the server by the owner.
    if (post !== null) notePostRead(active.server, post, newest.id);
    void intend({ kind: "read", server: active.server, roomId: active.roomId, messageId: newest.id, ...(post === null ? {} : { postId: post }) }).catch(() => undefined);
  }, [active, tab, landed, atEnd, intend, post]);
  const markNow = useRef(mark);
  markNow.current = mark;

  // Coming back to the window with the newest message on screen is reading it.
  useEffect(() => {
    const onFocus = () => markNow.current();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);

  return useCallback(
    (id: MessageId) => {
      seen.current = { tab, id };
      markNow.current();
    },
    [tab],
  );
}
