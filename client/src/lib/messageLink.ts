/**
 * A message's link (SPEC §4.7, PROTOCOL §2.2, #993):
 * `https://linger.example/message/ID`, where ID is the message's id as the
 * wire writes it, 32 lowercase hex digits. Built from the address the app
 * signed in with, as an invite link is (`host.ts`), so it's the address
 * everybody on the server already uses.
 *
 * The id is all it carries. A link is read strictly: only the shape this
 * builds is a message's link, and anything else is any other link.
 */
import type { MessageId } from "../generated/MessageId";

/** The path a message's link has, and nothing after it. */
const PATH = /^\/message\/([0-9a-f]{32})$/;

/** A message's link: the server's origin and the message. */
export interface MessageLink {
  /** `https://linger.example`, as `URL.origin` writes it. */
  origin: string;
  id: MessageId;
}

/** The link Copy link copies, for a message on the server at `baseUrl`. */
export function messageLinkOf(baseUrl: string, id: MessageId): string {
  return `${baseUrl.replace(/\/+$/, "")}/message/${id}`;
}

/** A link as a message's link, or null for anything that isn't exactly one. */
export function readMessageLink(raw: string): MessageLink | null {
  if (raw.length > 2048) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") return null;
  const id = PATH.exec(url.pathname)?.[1];
  return id === undefined ? null : { origin: url.origin, id };
}

/** The origin of a server's address, the way a link's is compared. */
export function originOf(baseUrl: string): string | null {
  try {
    return new URL(baseUrl).origin;
  } catch {
    return null;
  }
}

/** Which of the servers signed in to a message's link is to, if any. */
export function serverOfLink(servers: Iterable<string>, link: MessageLink): string | null {
  for (const server of servers) if (originOf(server) === link.origin) return server;
  return null;
}
