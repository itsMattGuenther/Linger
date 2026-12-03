/**
 * Following a message's link (SPEC §4.7, #993), clicked in a conversation,
 * its message of the day or Media: the message is the one a card already
 * holds, or the server it's shown on is asked about it once (`openLinked`),
 * and the conversation it's in opens at it, as a search hit's does. A
 * message's link is for moving around a server from inside it: one to any
 * other server is an ordinary link, for the browser.
 */
import type { MessageId } from "../../generated/MessageId";
import type { RoomId } from "../../generated/RoomId";
import type { AuthedApi } from "../../lib/api";
import { openExternal } from "../../lib/external";
import { openLinked, serverState } from "../../lib/gateway";
import { originOf, readMessageLink } from "../../lib/messageLink";

/**
 * What a link to a message this person can't have says, whether it was never
 * there, was in a DM they aren't in, or is in one they left: the server
 * doesn't tell those apart, and neither does this.
 */
export const CANT_SEE = "That message isn't there, or isn't one you can see.";

/** Where a linked message is, or what to say instead. */
export type Found = { kind: "found"; roomId: RoomId; dm: boolean } | { kind: "problem"; words: string } | { kind: "old" };

/**
 * Where a linked message is, for a click: the one a card holds, or the
 * server's answer to one ask now (`openLinked`). `name` is the server's, for
 * when it can't be asked.
 */
export async function findLinked(api: AuthedApi, id: MessageId, name: string): Promise<Found> {
  const found = await openLinked(api, id);
  if (found === "old") return { kind: "old" };
  if (found === null) return { kind: "problem", words: `Couldn't open that message on ${name}. Try again.` };
  if (found.kind === "unseen") return { kind: "problem", words: CANT_SEE };
  const roomId = found.message.room_id;
  return { kind: "found", roomId, dm: serverState(api.baseUrl).dms.some((one) => one.id === roomId) };
}

/** The server a link is shown on, as following a message's link needs it. */
export interface LinkServer {
  api: AuthedApi;
  /** Its name, for saying what went wrong there. */
  name: string;
  /**
   * Whether it answers a message's link (`message_links`); left out until it
   * has said. One that says it doesn't has its links drawn and opened as
   * any other. One that hasn't said yet is asked when a link is clicked, and
   * a server from before them answers that it can't (`"old"`), so the link
   * opens in the browser after all.
   */
  messageLinks: boolean | undefined;
}

/**
 * The message a link is to, when it opens in Linger: a message's link to the
 * server it's shown on. Null for any other link, a message's link to another
 * server included.
 */
export function linkedHere(href: string, at: LinkServer | null): MessageId | null {
  if (at === null || at.messageLinks === false) return null;
  const link = readMessageLink(href);
  return link !== null && link.origin === originOf(at.api.baseUrl) ? link.id : null;
}

/** Where a found message opens: its conversation, at the message, wherever this window opens them. */
export type OpenAt = (roomId: RoomId, id: MessageId, conversation: "room" | "dm") => void | Promise<void>;

/**
 * An open asked of another window, Media's of the list through the window
 * bus, with its failure in words the place it was clicked can say (#993):
 * what the bus says is for logs.
 */
export function openInWords(opening: Promise<void>): Promise<void> {
  return opening.catch(() => {
    throw new Error("Couldn't open that message.");
  });
}

/**
 * Follow a link clicked in Linger, on the server `at` it's shown on. A
 * message's link there opens the message (SPEC §4.7); any other link is a
 * page, for the browser, as it always was. The promise rejects with the words
 * to show where the link was clicked when the message can't be opened:
 * `followSaying` shows them, and every place a link can be clicked uses it.
 */
export function followLink(href: string, at: LinkServer | null, open: OpenAt): void | Promise<void> {
  const id = linkedHere(href, at);
  if (at === null || id === null) {
    openExternal(href);
    return;
  }
  return findLinked(at.api, id, at.name).then(async (found) => {
    if (found.kind === "old") {
      openExternal(href);
      return;
    }
    if (found.kind === "problem") throw new Error(found.words);
    await open(found.roomId, id, found.dm ? "dm" : "room");
  });
}

/**
 * Follow a link with `follow`, and say with `say` why a message's link
 * couldn't be opened, where it was clicked: a message's problem line, the
 * message of the day's, Media's status line. `say(null)` clears a line an
 * earlier click left there.
 *
 * `turns` is the place's own count, which goes up with every click and with
 * anything else said there: an answer is said only while its click is the
 * newest thing, so a slow one never covers a newer click's or another line.
 * Nothing is said for a link that went to the browser.
 */
export function followSaying(follow: (href: string) => void | Promise<void>, href: string, turns: { current: number }, say: (words: string | null) => void): void {
  const following = follow(href);
  if (!following) return;
  turns.current += 1;
  const turn = turns.current;
  say(null);
  void following.catch((error: unknown) => {
    if (turns.current === turn) say(error instanceof Error ? error.message : "Couldn't open it.");
  });
}
