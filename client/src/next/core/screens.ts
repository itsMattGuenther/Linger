import type { RoomId } from "../../generated/RoomId";
import { type GatewayState, voicePeersIn } from "../../lib/gateway";
import type { ScreenQuality } from "../../generated/ScreenQuality";
import type { ShareStopped } from "../../lib/screen/share";

/**
 * Who is sharing a screen and who is watching whom (SPEC §4.20, #360), read
 * from the server's `voice.state`, which says both for everybody in a room's
 * voice. Keyed by session, as voice is: somebody on two computers is two
 * seats, and a share is one of them.
 */

/** One share in a room's voice. */
export interface Sharer {
  session: string;
  userId: string;
  fps: 30 | 60;
}

/** The shares in a room's voice, in the server's order. */
export function sharersIn(state: GatewayState, roomId: RoomId): Sharer[] {
  return voicePeersIn(state, roomId).flatMap((peer) => (peer.screen ? [{ session: peer.session_id, userId: peer.user_id, fps: peer.screen.fps }] : []));
}

/** `userId`'s share in a room's voice, not this connection's own: its session, or null. */
export function shareBy(state: GatewayState, roomId: RoomId, userId: string): string | null {
  return sharersIn(state, roomId).find((one) => one.userId === userId && one.session !== state.sessionId)?.session ?? null;
}

/** Who is watching `session`'s share, as people, each once, in the server's order. */
export function watchersOf(state: GatewayState, roomId: RoomId, session: string): string[] {
  const seen = new Set<string>();
  for (const peer of voicePeersIn(state, roomId)) if (peer.watching === session) seen.add(peer.user_id);
  return [...seen];
}

/** The people sharing anywhere this person can see, by user id: the screen mark beside their name. */
export function sharingPeople(state: GatewayState): ReadonlySet<string> {
  const sharing = new Set<string>();
  for (const peers of Object.values(state.voice)) for (const peer of peers) if (peer.screen) sharing.add(peer.user_id);
  return sharing;
}

/** This connection's own seat, as the server has it: what it shares and watches. */
export function myScreen(state: GatewayState): { roomId: RoomId; sharing: boolean; watching: string | null } | null {
  const roomId = state.myVoice?.roomId;
  if (!roomId || state.sessionId === null) return null;
  const mine = voicePeersIn(state, roomId).find((peer) => peer.session_id === state.sessionId);
  if (!mine) return null;
  return { roomId, sharing: mine.screen !== undefined && mine.screen !== null, watching: mine.watching ?? null };
}

/** Whether this connection holds its voice seat in `roomId` now, as the server says. */
export function seatedIn(state: GatewayState, roomId: RoomId): boolean {
  return state.sessionId !== null && voicePeersIn(state, roomId).some((peer) => peer.session_id === state.sessionId);
}

/** The words for who is watching: "Matt, Eli and Dave are watching", never a number (SPEC §4.20, §4.2). */
export function watchingWords(names: readonly string[]): string {
  if (names.length === 0) return "Nobody's watching yet";
  if (names.length === 1) return `${names[0]} is watching`;
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]} are watching`;
}

/**
 * Share's choices (#732, #1031), named for what they look like, with the
 * size and speed on a second line: "Sharp text" promised a sharpness a
 * whole 4K screen, scaled to fit, never had. Original size is the screen as
 * it is, up to 4K: a smaller one is sent at its own size.
 */
export const SHARE_CHOICES: Readonly<Record<ScreenQuality, { label: string; detail: string }>> = {
  original: { label: "Original size", detail: "Up to 4K, 60 fps" },
  best: { label: "Best quality", detail: "1440p, 60 fps" },
  high: { label: "High quality", detail: "1080p, 60 fps" },
  low: { label: "Low quality", detail: "720p, 30 fps" },
};

/**
 * The tick under Share's two choices (#736): the computer's sound goes with
 * the picture, everything it plays except the call itself, which Linger
 * leaves out so nobody hears themselves come back.
 */
export const SHARE_SOUND = { label: "Share the computer's sound", detail: "Everything but this call" } as const;

/**
 * Your share's box with its sound going too (#736): a speaker after
 * "Sharing your screen", these words its tooltip and, for a screen reader,
 * the rest of the sentence.
 */
export const SHARING_SOUND = { title: "With the computer's sound", said: " and its sound" } as const;

/** Said in your share's box when its sound was asked for and couldn't go, or stopped (#736). */
export const SOUND_FAILED_WORDS = "The computer's sound couldn't be shared, so everyone watching sees your screen without it.";

/**
 * Your share's box, once your share has gone black for a while
 * (`lib/screen/black.ts`): said until that share stops, since leaving the
 * slide show that made it black brings the window back, and with it the box,
 * too late to see it while it was black.
 */
export const WENT_BLACK_WORDS =
  "Everyone watching saw a black screen. If you're showing slides, stop sharing, then share again and pick your whole screen, not the PowerPoint window: PowerPoint plays a slide show in a window of its own, so sharing only its window comes out black. If it's a game, switch the game to borderless or windowed in its settings: a game that takes over the whole screen can come out black too.";

/**
 * Why a share ended by itself, in words for the voice bar (#360); null when
 * there's nothing to say: you stopped it, or you left voice, which is plain
 * already.
 */
export function shareStoppedWords(why: ShareStopped): string | null {
  switch (why) {
    case "room-full":
      return "Three people are sharing here already, so yours didn't start.";
    case "not-signed-in":
      return "Sharing stopped: this server needs you to sign in again.";
    case "dropped":
      return "Sharing stopped: the connection to the server dropped.";
    case "no-encoder":
      return "This computer can't make the video Linger sends, so it can't share.";
    case "no-picker":
      return "This app can't ask for a screen on this computer.";
    case "no-screen":
      return "This computer didn't give Linger a screen to share.";
    case "no-frames":
      return "Linger couldn't read the screen you picked, so sharing stopped.";
    case "shell-failed":
      return "Sharing didn't start. Press Share to try again.";
    case "bad-hello":
      return "The server didn't take the share. It may need an update.";
    case "off":
      return "This server has screen sharing turned off.";
    case "busy":
      return "Sharing was started too many times in a minute. Try again in a moment.";
    case "not-in-voice":
    case "nothing-to-watch":
    case "replaced":
    case "ended":
      return null;
  }
}
