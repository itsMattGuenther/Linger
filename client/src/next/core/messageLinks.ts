/**
 * Following a message's link (SPEC §4.7, PROTOCOL §2.2, #993): clicked in a
 * conversation, its message of the day or Media, or handed to Linger by its
 * page's Open in Linger. Either way the server is asked about the one message
 * (`lookUpLinked`), and the conversation it's in opens at it, as a search
 * hit's does.
 */
import type { MessageId } from "../../generated/MessageId";
import type { RoomId } from "../../generated/RoomId";
import type { AuthedApi } from "../../lib/api";
import { openExternal } from "../../lib/external";
import { lookUpLinked, serverState } from "../../lib/gateway";
import { readMessageLink, serverOfLink } from "../../lib/messageLink";

/**
 * What a link to a message this person can't have says, whether it was never
 * there, was in a DM they aren't in, or is in one they left: the server
 * doesn't tell those apart, and neither does this.
 */
export const CANT_SEE = "That message isn't there, or isn't one you can see.";

/** Where a linked message is, or what to say instead. */
export type Found = { kind: "found"; roomId: RoomId; dm: boolean } | { kind: "problem"; words: string };

/** Ask the server where a linked message is. `name` is the server's, for when it can't be asked. */
export async function findLinked(api: AuthedApi, id: MessageId, name: string): Promise<Found> {
  const found = await lookUpLinked(api, id);
  if (found === null) return { kind: "problem", words: `Couldn't open that message on ${name}. Try again.` };
  if (found.kind === "unseen") return { kind: "problem", words: CANT_SEE };
  const roomId = found.message.room_id;
  return { kind: "found", roomId, dm: serverState(api.baseUrl).dms.some((one) => one.id === roomId) };
}

/** A server signed in to here, as following a message's link needs it. */
export interface LinkServer {
  api: AuthedApi;
  /** Its name, for saying what went wrong there. */
  name: string;
  /** Whether it answers a message's link (`message_links`); left out until it has said. */
  messageLinks: boolean | undefined;
}

/**
 * The message a link is to, when it opens in Linger: a message's link to a
 * server signed in to here, which answers them. Null for any other link.
 */
export function linkedHere(href: string, servers: ReadonlyMap<string, LinkServer>): { server: string; at: LinkServer; id: MessageId } | null {
  const link = readMessageLink(href);
  const server = link === null ? null : serverOfLink(servers.keys(), link);
  const at = server === null ? undefined : servers.get(server);
  return link === null || server === null || at?.messageLinks !== true ? null : { server, at, id: link.id };
}

/** Where a found message opens: its conversation, at the message, wherever this window opens them. */
export type OpenAt = (server: string, roomId: RoomId, id: MessageId, conversation: "room" | "dm") => void | Promise<void>;

/**
 * Follow a link clicked in Linger. A message's link to a server signed in to
 * here that answers them opens the message (SPEC §4.7); any other link is a
 * page, for the browser, as it always was. The promise rejects with the words
 * to show where the link was clicked when the message can't be opened:
 * `followSaying` shows them, and every place a link can be clicked uses it.
 */
export function followLink(href: string, servers: ReadonlyMap<string, LinkServer>, open: OpenAt): void | Promise<void> {
  const here = linkedHere(href, servers);
  if (here === null) {
    openExternal(href);
    return;
  }
  return findLinked(here.at.api, here.id, here.at.name).then(async (found) => {
    if (found.kind === "problem") throw new Error(found.words);
    await open(here.server, found.roomId, here.id, found.dm ? "dm" : "room");
  });
}

/**
 * Follow a link with `follow`, and say with `say` why a message's link
 * couldn't be opened, where it was clicked: a message's problem line, the
 * message of the day's, Media's status line. `say(null)` clears what was said
 * before. Nothing is said for a link that went to the browser.
 */
export function followSaying(follow: (href: string) => void | Promise<void>, href: string, say: (words: string | null) => void): void {
  const following = follow(href);
  if (!following) return;
  say(null);
  void following.catch((error: unknown) => say(error instanceof Error ? error.message : "Couldn't open it."));
}
