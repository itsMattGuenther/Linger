/**
 * What a message's link says as a card (SPEC §4.7, #993): the message's first
 * line, and who wrote it and where. Drawn the size of a link's card from the
 * start, so it never makes a row grow once it's been measured.
 *
 * The server decides who sees anything (`GET /messages/:id`). This only says
 * what it answered, and keeps two things back on this side: the words of
 * somebody you blocked, and the words of a deleted message, which the server
 * has already emptied.
 *
 * A post or a reply on a board (SPEC §4.21, #991) says the board and the post
 * too: a post by its title, a reply by its words and the post it's in.
 */
import type { Message } from "../../../generated/Message";
import type { MessageId } from "../../../generated/MessageId";
import type { Room } from "../../../generated/Room";
import type { User } from "../../../generated/User";
import type { UserId } from "../../../generated/UserId";
import { conversationLabel } from "../../../lib/dm";
import type { Linked } from "../../../lib/gateway";
import { nameless } from "../../../lib/gone";
import { renderAs } from "../../../lib/media";
import { quotedTitle } from "./board";
import { excerpt } from "./words";

/** A message card's two lines, and the whole of it for a screen reader. */
export interface LinkedCardWords {
  title: string;
  where: string;
  label: string;
  /** Not the message's words: the card is drawn quieter. */
  quiet: boolean;
  /** A post or a reply (#991): drawn with the board's mark, not a message's. */
  board?: true;
  /** The first picture in the post or reply, as the server addresses it: drawn in the mark's place. */
  picture?: string;
}

/** What the card needs to know about the server it's on. */
export interface LinkedPlace {
  me: UserId | null;
  users: readonly User[];
  /** Rooms, DMs and boards: a link can be to any of them. */
  conversations: readonly Room[];
  blocked: ReadonlySet<string>;
  gone?: ReadonlySet<string>;
  /**
   * The linked messages held (`GatewayState.linked`): a reply's card names
   * its post from the post's opening, which is asked about along with it
   * (#991, `lookUpLinked`).
   */
  linked?: Readonly<Record<MessageId, Linked>>;
}

/**
 * The card for a linked message, or null where it's drawn as the link it is:
 * a message this person can't see, which looks exactly like one that was
 * never there. Until the server answers it says "A message" over the
 * server's address.
 */
export function linkedCardWords(linked: Linked | undefined, place: LinkedPlace, domain: string): LinkedCardWords | null {
  if (linked === undefined) return { title: "A message", where: domain, label: `A message, ${domain}`, quiet: true };
  if (linked.kind === "unseen") return null;
  const { message } = linked;
  const room = place.conversations.find((one) => one.id === message.room_id);
  const who = place.users.find((user) => user.id === message.author_id)?.display_name ?? nameless(message.author_id, place.gone);
  if (room?.kind === "board") return boardCardWords(message, room, who, place);
  const label = conversationLabel(room, [...place.users], place.me, place.gone);
  // A one-to-one DM is named by the other person, who may be who wrote it:
  // "Sam in your DM", not "Sam in a DM with Sam".
  const there = label === undefined ? "" : room?.kind !== "dm" ? `in ${label}` : label === who ? "in your DM" : `in a DM with ${label}`;
  if (message.deleted_at !== null) {
    const title = "This message was deleted";
    return { title, where: there || domain, label: there ? `${title}, ${there}` : title, quiet: true };
  }
  if (place.blocked.has(message.author_id)) {
    const title = `From ${who}, who you blocked`;
    return { title, where: there || domain, label: there ? `${title}, ${there}` : title, quiet: true };
  }
  const title = excerpt(message.body, 200) || (message.attachments.length > 0 ? "a file" : "a message");
  const where = there ? `${who} ${there}` : who;
  return { title, where, label: `${who}: ${title}${there ? `, ${there}` : ""}`, quiet: false };
}

/**
 * A post's card or a reply's (SPEC §4.21): a post by its title, "Sam in WoW
 * guides"; a reply by its first line, "Sam in “Dungeon guides” on WoW
 * guides", or only the board while its post isn't known yet. A deleted one
 * says which it was, and a picture in it stands where the board's mark is.
 */
function boardCardWords(message: Message, board: Room, who: string, place: LinkedPlace): LinkedCardWords {
  const reply = message.post_id !== undefined;
  const post = message.post_id === undefined ? undefined : postInWords(place.linked?.[message.post_id], place.blocked);
  const there = post === undefined ? `in ${board.name}` : `in ${post} on ${board.name}`;
  if (message.deleted_at !== null) {
    const title = reply ? "This reply was deleted" : "This post was deleted";
    return { title, where: there, label: `${title}, ${there}`, quiet: true, board: true };
  }
  if (place.blocked.has(message.author_id)) {
    const title = `From ${who}, who you blocked`;
    return { title, where: there, label: `${title}, ${there}`, quiet: true, board: true };
  }
  const title = reply ? excerpt(message.body, 200) || (message.attachments.length > 0 ? "a file" : "a reply") : message.title || "a post";
  const picture = message.attachments.find((file) => renderAs(file.mime) === "image");
  return {
    title,
    where: `${who} ${there}`,
    label: `A ${reply ? "reply" : "post"} by ${who}: ${title}, ${there}`,
    quiet: false,
    board: true,
    ...(picture === undefined ? {} : { picture: picture.display_url ?? picture.url }),
  };
}

/**
 * The post a reply is in, in words, from its opening as held: “its title”,
 * or "a deleted post". Undefined while the opening isn't known, and for a
 * post started by somebody you blocked, whose title is their words
 * (PROTOCOL §4, "Block"): the card names only the board.
 */
function postInWords(opening: Linked | undefined, blocked: ReadonlySet<string>): string | undefined {
  if (opening?.kind !== "message") return undefined;
  if (opening.message.deleted_at !== null) return quotedTitle(null);
  return blocked.has(opening.message.author_id) ? undefined : quotedTitle(opening.message.title ?? null);
}
