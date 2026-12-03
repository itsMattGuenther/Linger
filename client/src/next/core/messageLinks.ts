/**
 * Following a message's link (SPEC §4.7, PROTOCOL §2.2, #993): clicked in a
 * conversation, or handed to Linger by its page's Open in Linger. Either way
 * the server is asked about the one message (`lookUpLinked`), and the
 * conversation it's in opens at it, as a search hit's does.
 */
import type { MessageId } from "../../generated/MessageId";
import type { RoomId } from "../../generated/RoomId";
import type { AuthedApi } from "../../lib/api";
import { lookUpLinked, serverState } from "../../lib/gateway";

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
