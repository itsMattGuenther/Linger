/**
 * What a message's link says as a card (SPEC §4.7, #993): the message's first
 * line, and who wrote it and where. Drawn the size of a link's card from the
 * start, so it never makes a row grow once it's been measured.
 *
 * The server decides who sees anything (`GET /messages/:id`). This only says
 * what it answered, and keeps two things back on this side: the words of
 * somebody you blocked, and the words of a deleted message, which the server
 * has already emptied.
 */
import type { Room } from "../../../generated/Room";
import type { User } from "../../../generated/User";
import type { UserId } from "../../../generated/UserId";
import { conversationLabel } from "../../../lib/dm";
import type { Linked } from "../../../lib/gateway";
import { nameless } from "../../../lib/gone";
import { excerpt } from "./words";

/** A message card's two lines, and the whole of it for a screen reader. */
export interface LinkedCardWords {
  title: string;
  where: string;
  label: string;
  /** Not the message's words: the card is drawn quieter. */
  quiet: boolean;
}

/** What the card needs to know about the server it's on. */
export interface LinkedPlace {
  me: UserId | null;
  users: readonly User[];
  /** Rooms and DMs both: a link can be to either. */
  conversations: readonly Room[];
  blocked: ReadonlySet<string>;
  gone?: ReadonlySet<string>;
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
  const label = conversationLabel(room, [...place.users], place.me, place.gone);
  const who = place.users.find((user) => user.id === message.author_id)?.display_name ?? nameless(message.author_id, place.gone);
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
