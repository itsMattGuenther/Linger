import { type FormEvent, type KeyboardEvent, memo, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { CreatePollRequest } from "../../../generated/CreatePollRequest";
import type { CustomEmoji } from "../../../generated/CustomEmoji";
import type { Message } from "../../../generated/Message";
import type { MessageId } from "../../../generated/MessageId";
import type { User } from "../../../generated/User";
import { useAutoGrow } from "../../../lib/autoGrow";
import { insertGlyph } from "../../../lib/composerEmoji";
import { loadEmoji, onEmojiLoaded } from "../../../lib/emoji";
import { rememberEmoji } from "../../../lib/emoji/recent";
import { dropZone } from "../../../lib/shellDrops";
import { completeShortcode, convertShortcodes, putShortcode } from "../../../lib/emoji/shortcodes";
import { type MentionPerson, type MentionTyping, putMention } from "../../core/chat/mentions";
import { onHeld, takeHeldProblem } from "../../core/shareInbox";
import { MAX_MOTD_CHARS, motdCommand, typingMotd } from "../../core/chat/motd";
import { MAX_POLL_QUESTION_CHARS, pollCommand, typingPoll } from "../../core/chat/poll";
import { afterFailure, canSend, type ComposerNow, dropUnsent, keepUnsent, nonceFor, saysNothing, type Submission } from "../../core/chat/sending";
import { pasteFits, planPaste } from "../../core/chat/paste";
import { excerpt } from "../../core/chat/words";
import { Button, Icon, IconButton, Name } from "../../kit";
import { MAX_MESSAGE_CHARS } from "./EditBox";
import { EmojiPicker, type PickedEmoji } from "./EmojiPicker";
import "./Composer.css";
import type { DraftFile } from "../../core/chat/drafts";
import { useFitsOneLine } from "./useFitsOneLine";
import { useEmojiIndex } from "./useEmojiIndex";
import { shortcodeGlyph, useEmojiShortcodes } from "./useEmojiShortcodes";
import { useMentions } from "./useMentions";
import type { VoiceMessageControls } from "./useVoiceMessages";
import { VoiceMessagePanel } from "./VoiceMessagePanel";
import { PollPanel } from "./PollPanel";

/** `linger-core::limits::MAX_ATTACHMENTS_PER_MESSAGE`, mirrored to refuse the eleventh file up front. */
export const MAX_ATTACHMENTS = 10;

/**
 * How long a paste's words wait on the desktop shell for a picture before
 * going in anyway (core/chat/paste.ts). It answers in a moment; this is for
 * a clipboard owner that doesn't.
 */
const WORDS_WAIT_MS = 1500;

/** A paste this soon after a middle-button press is that click's selection paste. */
const MIDDLE_PASTE_MS = 1000;

/** A file on its way into the next message. The window uploads it; the composer shows it. */
export type { DraftFile };

const NOBODY: readonly MentionPerson[] = [];
const NO_EMOJI: readonly CustomEmoji[] = [];

export interface ComposerProps {
  /**
   * The conversation showing (its tab id). The box keeps a draft, a problem
   * and any unsent messages per conversation while the window is open
   * (decision 11), so switching tabs never carries a half-typed line along.
   */
  conversation: string;
  /** "#general", or the people in a DM. */
  title: string;
  isDm: boolean;
  /** What a reply answers. `nameless` is what to call its author when there's no card: "someone", or "Deleted account" (#650). */
  replyTo: { message: Message; author: User | undefined; nameless?: string } | null;
  onClearReply: () => void;
  /** A failed send went back in the box: reply to this again. */
  onRestoreReply: (id: MessageId) => void;
  /** Files waiting for the next message in this conversation. */
  files: readonly DraftFile[];
  onAttach: (files: File[]) => void;
  onRemoveFile: (key: string) => void;
  /** Send a file that didn't go up again, from the start (#801). */
  onRetryFile: (key: string) => void;
  /** A failed send went back in the box: these files are the draft's again. */
  onRestoreFiles: (keys: string[]) => void;
  /**
   * Send, in `submission.conversation`. The window takes the named files out
   * of the draft for the attempt and holds them until it resolves: on
   * success they're gone, on failure they wait with the unsent message (or
   * come back with `onRestoreFiles`). Rejects with a sentence.
   */
  onSend: (submission: Submission) => Promise<void>;
  /** Someone typed (the store rate-limits what it sends). */
  onTyping: () => void;
  /** Up in an empty box: edit your last message. */
  onEditLast: () => void;
  /** Changes when the window wants the cursor in the box: it opened, or a conversation was opened from the list. */
  focusRequest?: number;
  /**
   * A draft that came with a conversation from another window. Put in that
   * conversation's box if it's empty; a new object each time one arrives.
   */
  seed?: { conversation: string; text: string } | null;
  /**
   * The seed has been dealt with: put in, or not because the box already
   * held words. It's never put in twice, so the window lets go of it: a
   * box drawn again later (after the words were sent) mustn't bring them back.
   */
  onSeeded?: (seed: { conversation: string; text: string }) => void;
  /** The box's text changed, for a window that has to carry it elsewhere. Called often: keep it cheap. */
  onDraft?: (conversation: string, text: string) => void;
  /**
   * Where half-typed lines are kept between tabs and restarts (decision 11,
   * core/chat/keptDrafts.ts). Left out, a draft lasts as long as the box.
   */
  keep?: { load: (conversation: string) => string; save: (conversation: string, text: string) => void };
  /**
   * Who an `@` offers here, in order (core/chat/mentions.ts `mentionable`):
   * everyone on the server with the room's people first, or a DM's people.
   */
  mentionable?: readonly MentionPerson[];
  /**
   * Where the page's own paste event can't see a picture on the clipboard
   * (WebKitGTK, the Linux app): the desktop shell's reader, which the box
   * asks instead (#276, core/chat/paste.ts). Left out where the engine shows
   * the paste its files.
   */
  clipboardImage?: () => Promise<File | null>;
  /**
   * Voice messages (#401): the microphone button and the panel it opens,
   * for this conversation. Left out where there's no recorder.
   */
  voiceMessage?: VoiceMessageControls;
  /** The conversation's server's own emoji (#359), offered after a `:` and in the picker. */
  customEmoji?: readonly CustomEmoji[];
  /** The server's name, which the picker calls its own emoji by. */
  serverName?: string;
  /**
   * `/motd` in a room's box (#464): whether you may set the room's message of
   * the day (the host or a co-host), and setting it, which rejects with a
   * sentence. Left out in a DM, which has none.
   */
  motd?: { allowed: boolean; set: (text: string) => Promise<void> };
  /**
   * `/poll` in a room's box (#474): whether you may ask the room a question
   * (the host or a co-host, as with every `/` command), and asking it, which
   * rejects with a sentence. Left out in a DM, which has none.
   */
  poll?: { allowed: boolean; start: (request: CreatePollRequest) => Promise<void> };
  /**
   * What the empty box says in place of "Say something in …", whole and
   * short for when the whole doesn't fit on its line: on a board, "Add to
   * “WoW dungeon guides”" in a post, or what starts a new one (SPEC §4.21).
   */
  prompt?: { whole: string; short: string };
}

/**
 * The message box (SPEC §4.7 "Sending", lessons L-12 and L-16).
 *
 * - Enter sends at once and keeps focus; what you type next is the next
 *   message. Shift+Enter adds a line. Several sends can be in flight.
 * - A send that fails goes back in the box only if the box is untouched;
 *   otherwise it waits apart with a retry. A newer draft is never touched.
 *   Sent again either way, unchanged, it carries its first try's one-time
 *   key, so a send that did land isn't posted twice (#524).
 * - It grows with its text by measuring a hidden copy, never the page, so
 *   typing never lays out the conversation (L-12). Its state is its own, so
 *   a keystroke redraws only the box.
 * - An `@` at the start of a word offers people to mention (#267,
 *   `useMentions`); choosing one puts in their `@username`.
 * - A picture pasted from the clipboard goes on the draft like a file added
 *   with the + button, and wins over any words copied with it (#276,
 *   core/chat/paste.ts).
 * - A `:` and two characters offer emoji by name (#359, `useEmojiShortcodes`),
 *   and a finished `:smiley:` becomes 😃 as it's typed. A server's own emoji
 *   goes in as its `:name:`, which the conversation draws as the picture.
 * - `/motd` sets the room's message of the day instead of sending (#464), and
 *   a line over the box says so from `/m` on. Typing it isn't "typing…".
 */
export const Composer = memo(function Composer({
  conversation,
  title,
  isDm,
  replyTo,
  onClearReply,
  onRestoreReply,
  files,
  onAttach,
  onRemoveFile,
  onRetryFile,
  onRestoreFiles,
  onSend,
  onTyping,
  onEditLast,
  focusRequest,
  seed,
  onSeeded,
  onDraft,
  keep,
  mentionable = NOBODY,
  clipboardImage,
  voiceMessage,
  customEmoji = NO_EMOJI,
  serverName = "This server",
  motd,
  poll,
  prompt,
}: ComposerProps) {
  const [drafts, setDrafts] = useState<ReadonlyMap<string, string>>(new Map());
  const [problems, setProblems] = useState<ReadonlyMap<string, string>>(new Map());
  const [unsent, setUnsent] = useState<Submission[]>([]);
  const [inFlight, setInFlight] = useState<ReadonlySet<number>>(new Set());
  const [emoji, setEmoji] = useState(false);
  // The poll being asked (#474), in the conversation it's for.
  const [asking, setAsking] = useState<{ conversation: string; question: string } | null>(null);
  const serial = useRef(0);
  // A failed send put back in its box, per conversation: sent again as it
  // was, it's the same send and keeps its one-time key (#524).
  const restoredSend = useRef<Map<string, Submission>>(new Map());
  const box = useRef<HTMLTextAreaElement | null>(null);
  const boxRow = useRef<HTMLDivElement | null>(null);
  const picker = useRef<HTMLInputElement | null>(null);
  // Where the caret goes once a chosen mention is in the box.
  const caretAfter = useRef<number | null>(null);
  // When the middle button last went down in the box (a selection paste).
  const middleAt = useRef(Number.NEGATIVE_INFINITY);
  // Pastes waiting on the desktop shell, finished in the order they were made.
  const pasting = useRef<Promise<void>>(Promise.resolve());

  const draft = drafts.get(conversation) ?? keep?.load(conversation) ?? "";
  const problem = problems.get(conversation) ?? null;

  // What the box holds right now, for deciding what a late failure may touch.
  const now = useRef<ComposerNow>({ conversation, draft, fileCount: files.length, replying: replyTo !== null });
  now.current = { conversation, draft, fileCount: files.length, replying: replyTo !== null };

  useAutoGrow(box, draft);

  useEffect(() => {
    if (focusRequest !== undefined) box.current?.focus();
  }, [focusRequest]);

  // Choosing to reply is choosing to type; showing another tab that has a
  // reply waiting is not.
  const replyId = replyTo?.message.id ?? null;
  const lastReply = useRef({ conversation, id: replyId });
  useEffect(() => {
    const before = lastReply.current;
    lastReply.current = { conversation, id: replyId };
    if (replyId !== null && before.conversation === conversation && before.id !== replyId) box.current?.focus();
  }, [conversation, replyId]);

  // The emoji panel belongs to the box it was opened over, and closes on a
  // click anywhere else.
  const emojiAnchor = useRef<HTMLSpanElement | null>(null);
  useEffect(() => setEmoji(false), [conversation]);
  useEffect(() => {
    if (!emoji) return;
    const onPointer = (event: PointerEvent) => {
      if (event.target instanceof Node && emojiAnchor.current?.contains(event.target)) return;
      setEmoji(false);
    };
    document.addEventListener("pointerdown", onPointer, true);
    return () => document.removeEventListener("pointerdown", onPointer, true);
  }, [emoji]);

  const change = (next: string, where = conversation) => {
    setDrafts((held) => new Map(held).set(where, next));
    if (where === now.current.conversation) now.current = { ...now.current, draft: next };
    onDraft?.(where, next);
    keep?.save(where, next);
  };

  // A draft that travelled here from another window, into an empty box only.
  useEffect(() => {
    if (!seed) return;
    setDrafts((held) => {
      if ((held.get(seed.conversation) ?? keep?.load(seed.conversation) ?? "") !== "") return held;
      onDraft?.(seed.conversation, seed.text);
      keep?.save(seed.conversation, seed.text);
      return new Map(held).set(seed.conversation, seed.text);
    });
    onSeeded?.(seed);
  }, [seed]);

  const say = (text: string | null, where = conversation) =>
    setProblems((held) => {
      const next = new Map(held);
      if (text === null) next.delete(where);
      else next.set(where, text);
      return next;
    });

  const mentions = useMentions({
    box,
    anchor: boxRow,
    conversation,
    people: mentionable,
    put: (typing: MentionTyping, user: User) => {
      const next = putMention(draft, typing, user.username, MAX_MESSAGE_CHARS);
      if (next === null) {
        say(`A message can be at most ${MAX_MESSAGE_CHARS} characters.`);
        return;
      }
      caretAfter.current = next.caret;
      change(next.text);
      onTyping();
    },
  });
  const shortcodes = useEmojiShortcodes({
    box,
    anchor: boxRow,
    conversation,
    custom: customEmoji,
    put: (typing, pick) => {
      const insert = "glyph" in pick ? pick.glyph : `:${pick.custom.name}:`;
      const next = putShortcode(draft, typing, insert, MAX_MESSAGE_CHARS);
      if (next === null) {
        say(`A message can be at most ${MAX_MESSAGE_CHARS} characters.`);
        return;
      }
      rememberEmoji("glyph" in pick ? { glyph: pick.glyph } : { name: pick.custom.name });
      caretAfter.current = next.caret;
      change(next.text);
      onTyping();
    },
  });
  // The emoji list, once there's a `:` that might be a shortcode or the
  // picker is open: a finished `:smiley:` needs it to become 😃.
  useEmojiIndex(emoji || draft.includes(":"));
  const glyphOf = (name: string) => shortcodeGlyph(name, (own) => customEmoji.some((one) => one.name === own));

  // Shortcodes finished before the list had loaded become emoji the moment
  // it arrives. The box itself says what's typed, since a key can be in it
  // before it's in the draft, and the change is drawn at once: a key pressed
  // straight after lands on the new words instead of putting the old ones back
  // with the caret where the new ones would have had it.
  const catchUp = useRef(() => {});
  catchUp.current = () => {
    const field = box.current;
    if (!field) return;
    const done = convertShortcodes(field.value, field.selectionStart, glyphOf);
    if (done.text === field.value) return;
    caretAfter.current = done.caret;
    flushSync(() => change(done.text));
  };
  useEffect(() => onEmojiLoaded(() => catchUp.current()), []);

  useLayoutEffect(() => {
    const at = caretAfter.current;
    if (at === null) return;
    caretAfter.current = null;
    box.current?.setSelectionRange(at, at);
  }, [draft]);

  const ready = files.filter((file) => file.ready);
  const uploading = files.some((file) => !file.ready && file.problem === null);

  const deliver = async (submission: Submission): Promise<void> => {
    setInFlight((held) => new Set(held).add(submission.key));
    say(null, submission.conversation);
    try {
      await onSend(submission);
      setUnsent((held) => dropUnsent(held, submission.key));
    } catch (error) {
      say(error instanceof Error ? error.message : "Couldn't send the message.", submission.conversation);
      if (afterFailure(submission, now.current) === "restore") {
        restoredSend.current.set(submission.conversation, submission);
        change(submission.body, submission.conversation);
        if (submission.replyTo !== null) onRestoreReply(submission.replyTo);
        if (submission.fileKeys.length > 0) onRestoreFiles(submission.fileKeys);
        setUnsent((held) => dropUnsent(held, submission.key));
      } else {
        setUnsent((held) => keepUnsent(held, submission));
      }
    } finally {
      setInFlight((held) => {
        const next = new Set(held);
        next.delete(submission.key);
        return next;
      });
    }
  };

  // `/motd`: the room's message of the day, set rather than sent (#464). A
  // refusal says why and leaves the box as it is; a failure puts the words
  // back, unless something new was typed meanwhile.
  const setMotd = (text: string) => {
    if (!motd) {
      say("A DM has no message of the day.");
      return;
    }
    if (!motd.allowed) {
      say("Only the host or a co-host can set the message of the day.");
      return;
    }
    if ([...text].length > MAX_MOTD_CHARS) {
      say(`A message of the day is at most ${MAX_MOTD_CHARS} characters.`);
      return;
    }
    if (files.length > 0) {
      say("A message of the day can't carry files. Send them on their own.");
      return;
    }
    const where = conversation;
    const typed = draft;
    change("");
    say(null);
    box.current?.focus();
    void motd.set(text).catch((error: unknown) => {
      say(error instanceof Error ? error.message : "Couldn't set the message of the day.", where);
      if (now.current.conversation === where && now.current.draft === "") change(typed, where);
    });
  };

  // `/poll`: ask the room a question (#474). Enter opens the panel with what
  // was typed after it as the question. Where you can't, the line over the
  // box already says why, so Enter just leaves the box as it is.
  const startPoll = (question: string) => {
    if (!poll?.allowed) return;
    if (files.length > 0) {
      say("A poll can't carry files. Send them on their own.");
      return;
    }
    setAsking({ conversation, question: question.slice(0, MAX_POLL_QUESTION_CHARS) });
    change("");
    say(null);
  };
  const stopAsking = () => {
    setAsking(null);
    box.current?.focus();
  };

  const submit = () => {
    const asked = pollCommand(draft);
    if (asked !== null) {
      startPoll(asked);
      return;
    }
    const command = motdCommand(draft);
    if (command !== null) {
      setMotd(command);
      return;
    }
    const verdict = canSend(draft, ready.length, uploading);
    if (!verdict.ok) {
      if (verdict.blocked) say(verdict.blocked);
      return;
    }
    serial.current += 1;
    const what = {
      conversation,
      // Letters that draw nothing are as empty as spaces: files go without them (#512).
      body: saysNothing(draft) ? "" : draft.trim(),
      replyTo: replyTo?.message.id ?? null,
      fileKeys: ready.map((file) => file.key),
    };
    const restored = restoredSend.current.get(conversation) ?? null;
    restoredSend.current.delete(conversation);
    const submission: Submission = { key: serial.current, nonce: nonceFor(what, restored, () => crypto.randomUUID()), ...what };
    // Committed on Enter: from here on, keystrokes belong to the next message.
    change("");
    onClearReply();
    box.current?.focus();
    void deliver(submission);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // The : and @ lists, while one is open, have the arrows, Enter, Tab and Escape.
    if (shortcodes.onKey(event)) return;
    if (mentions.onKey(event)) return;
    if (event.key === "Escape" && emoji) {
      event.preventDefault();
      setEmoji(false);
      return;
    }
    if (event.key === "Escape" && replyTo) {
      event.preventDefault();
      onClearReply();
      return;
    }
    if (event.key === "ArrowUp" && draft === "") {
      event.preventDefault();
      onEditLast();
      return;
    }
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  };

  const attach = (chosen: File[]) => {
    const room = MAX_ATTACHMENTS - now.current.fileCount;
    say(chosen.length > room ? `One message carries at most ${MAX_ATTACHMENTS} files.` : null);
    const taking = chosen.slice(0, Math.max(0, room));
    if (taking.length > 0) onAttach(taking);
  };

  // On Linux the shell takes a drop and the page asks for its files
  // (lib/shellDrops.ts, #673): this box is where they go when it lands here.
  const form = useRef<HTMLFormElement | null>(null);
  const takeDrop = useRef({ attach, say: (words: string) => say(words) });
  takeDrop.current = { attach, say: (words: string) => say(words) };
  useEffect(() => (form.current ? dropZone(form.current, () => takeDrop.current) : undefined), []);
  // Files shared to Linger (#785) reach this conversation's box through
  // useFileDrafts; why any of the share was left out is said here, as a
  // drop's is.
  useEffect(() => {
    const take = () => {
      const problem = takeHeldProblem(conversation);
      if (problem !== null) say(problem, conversation);
    };
    take();
    return onHeld(take);
  }, [conversation]);

  // A paste's words, put in where the engine would have put them: at the
  // caret, over any selection, cut to the box's length, and one step for
  // Undo of its own, not merged into the typing before or after.
  /** A paste the box will cut short says so: the engine cuts it without a word (#512). */
  const sayIfCut = (field: HTMLTextAreaElement, words: string) => {
    if (!pasteFits(field.value, field.selectionStart, field.selectionEnd, words, MAX_MESSAGE_CHARS))
      say(`Only the start of that paste fit. A message can be at most ${MAX_MESSAGE_CHARS} characters.`);
  };

  const putWords = (words: string) => {
    const field = box.current;
    if (!field) return;
    field.focus();
    sayIfCut(field, words);
    const text = words.replace(/\r\n?/g, "\n");
    const seal = () => field.setSelectionRange(field.selectionStart, field.selectionEnd, field.selectionDirection);
    seal();
    const put = document.execCommand("insertText", false, text);
    seal();
    if (put) return;
    // An engine without the editing command: the box's own state, with no Undo.
    const next = insertGlyph(now.current.draft, text, field.selectionStart, field.selectionEnd, MAX_MESSAGE_CHARS);
    if (next === null) {
      say(`A message can be at most ${MAX_MESSAGE_CHARS} characters.`);
      return;
    }
    caretAfter.current = next.caret;
    change(next.text);
    onTyping();
  };

  // A paste the engine can't finish: ask the desktop shell for the picture
  // on the clipboard, then attach it, or put the paste's words in. Pastes
  // finish in order, and only in the conversation they were made in.
  const pasteThroughShell = (read: () => Promise<File | null>, words: string) => {
    const where = conversation;
    const asked = read().catch(() => null);
    const answer = words === "" ? asked : Promise.race([asked, new Promise<null>((settle) => window.setTimeout(() => settle(null), WORDS_WAIT_MS))]);
    pasting.current = pasting.current
      .then(() => answer)
      .then((image) => {
        if (now.current.conversation !== where) return;
        if (image) attach([image]);
        else if (words !== "") putWords(words);
      })
      // One paste going wrong never holds up the next.
      .catch(() => undefined);
  };

  const putEmoji = (picked: PickedEmoji) => {
    const field = box.current;
    const from = field?.selectionStart ?? draft.length;
    // A server's own emoji goes in as `:name:`, a word of its own.
    const glyph =
      "glyph" in picked ? picked.glyph : `${from > 0 && !/\s/.test(draft[from - 1] ?? "") ? " " : ""}:${picked.custom.name}: `;
    const next = insertGlyph(draft, glyph, from, field?.selectionEnd ?? draft.length, MAX_MESSAGE_CHARS);
    if (next === null) {
      say(`A message can be at most ${MAX_MESSAGE_CHARS} characters.`);
      return;
    }
    change(next.text);
    setEmoji(false);
    requestAnimationFrame(() => {
      const node = box.current;
      if (!node) return;
      node.focus();
      node.setSelectionRange(next.caret, next.caret);
    });
  };

  const left = MAX_MESSAGE_CHARS - draft.length;
  const commandId = useId();
  const commanding = typingMotd(draft) ? "motd" : typingPoll(draft) ? "poll" : null;
  // Who it's to, when that fits on the box's one line; just "Say something"
  // when it doesn't, as on a phone, where the screen's title says it anyway.
  const named = replyTo ? "Say something back" : prompt ? prompt.whole : isDm ? `Say something to ${title}` : `Say something in ${title}`;
  const placeholder = useFitsOneLine(box, named) ? named : replyTo ? "Say something back" : (prompt?.short ?? "Say something");

  return (
    <form
      ref={form}
      className="nx-composer"
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        submit();
      }}
      // A dropped file is shared, never followed: a webview that navigates to
      // somebody's photo has replaced the app with it.
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault();
        attach([...event.dataTransfer.files]);
      }}
    >
      {replyTo ? (
        <div className="nx-composer-reply">
          <span className="nx-composer-reply-text">
            <span aria-hidden="true">↩ </span>
            Replying to {replyTo.author ? <Name person={replyTo.author} size="inline" /> : (replyTo.nameless ?? "someone")}:{" "}
            <span className="nx-composer-reply-words">{excerpt(replyTo.message.body, 90)}</span>
          </span>
          <IconButton icon="close" label="Don't reply" size="sm" onClick={onClearReply} />
        </div>
      ) : null}

      {unsent
        .filter((submission) => submission.conversation === conversation)
        .map((submission) => (
        <div className="nx-composer-unsent" key={submission.key} role="group" aria-label="Unsent message">
          <span className="nx-composer-unsent-text">
            <span className="nx-composer-unsent-label">Unsent</span> {submission.body || "a file"}
          </span>
          <Button size="sm" variant="secondary" busy={inFlight.has(submission.key)} disabled={inFlight.has(submission.key)} onClick={() => void deliver(submission)}>
            Retry
          </Button>
        </div>
      ))}

      {problem ? (
        <p className="nx-composer-problem" role="alert">
          {problem}
        </p>
      ) : null}

      {files.length === 0 ? null : (
        <ul className="nx-composer-files" aria-label="Files for this message" data-pictures={files.some((file) => file.preview) ? "yes" : undefined}>
          {files.map((file) => (
            <li key={file.key} className="nx-composer-file" data-problem={file.problem ? "yes" : undefined}>
              <span className="nx-composer-file-lead">
                {file.preview ? <img className="nx-composer-file-thumb" src={file.preview} alt="" draggable={false} /> : <Icon name="file" size="sm" />}
              </span>
              <span className="nx-composer-file-name">{file.name}</span>
              {file.problem ? null : file.waiting ? (
                <span className="nx-composer-file-waiting">Waiting for the server…</span>
              ) : file.ready ? null : (
                <span className="nx-composer-file-bar" role="progressbar" aria-label={`Uploading ${file.name}`} aria-valuenow={Math.round(file.progress * 100)}>
                  <span style={{ width: `${Math.round(file.progress * 100)}%` }} />
                </span>
              )}
              <IconButton icon="close" label={`Don't send ${file.name}`} size="sm" onClick={() => onRemoveFile(file.key)} />
              {/* Why it didn't go up, whole, on a line of its own under the
                  name: on a phone there's no room beside it (#801). */}
              {file.problem ? (
                <span className="nx-composer-file-trouble">
                  <span className="nx-composer-file-problem">{file.problem}</span>
                  {file.again ? (
                    <Button size="sm" variant="secondary" onClick={() => onRetryFile(file.key)}>
                      Try again
                    </Button>
                  ) : null}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {voiceMessage ? <VoiceMessagePanel controls={voiceMessage} title={title} /> : null}

      {poll && asking?.conversation === conversation ? (
        <PollPanel key={conversation} title={title} question={asking.question} onPost={(request) => poll.start(request).then(stopAsking)} onCancel={stopAsking} />
      ) : null}

      {commanding === "poll" ? (
        <p className="nx-composer-command" id={commandId}>
          <span className="nx-composer-command-name">/poll</span>
          <span className="nx-composer-command-what">
            {poll?.allowed
              ? `Asks ${title} a question. Enter opens it, so you can add the choices.`
              : poll
                ? "Only the host or a co-host can start a poll."
                : "A DM has no polls."}
          </span>
        </p>
      ) : null}

      {commanding === "motd" ? (
        <p className="nx-composer-command" id={commandId}>
          <span className="nx-composer-command-name">/motd</span>
          <span className="nx-composer-command-what">
            {motd?.allowed
              ? `Sets ${title}'s message of the day. Enter sets it for everyone; /motd on its own clears it.`
              : motd
                ? "Only the host or a co-host can set the message of the day."
                : "A DM has no message of the day."}
          </span>
        </p>
      ) : null}

      <div className="nx-composer-box" ref={boxRow}>
        <span className="nx-composer-prompt" aria-hidden="true">
          ›
        </span>
        <textarea
          ref={box}
          className="nx-composer-input"
          rows={1}
          value={draft}
          maxLength={MAX_MESSAGE_CHARS}
          placeholder={placeholder}
          aria-label={isDm ? `Message ${title}` : `Message in ${title}`}
          aria-describedby={commanding ? commandId : undefined}
          autoComplete="off"
          {...mentions.field}
          {...(shortcodes.open ? shortcodes.aria : {})}
          onSelect={(event) => {
            mentions.field.onSelect(event);
            shortcodes.track(event.currentTarget);
          }}
          onFocus={(event) => {
            mentions.field.onFocus(event);
            shortcodes.track(event.currentTarget);
            // Ready before the first `:`, so a quick :smiley: still becomes 😃.
            void loadEmoji();
          }}
          onBlur={() => {
            mentions.field.onBlur();
            shortcodes.close();
          }}
          onCompositionEnd={(event) => {
            mentions.field.onCompositionEnd(event);
            shortcodes.track(event.currentTarget);
          }}
          onChange={(event) => {
            const node = event.target;
            const done = completeShortcode(node.value, node.selectionStart, glyphOf);
            if (done) caretAfter.current = done.caret;
            change(done ? done.text : node.value);
            mentions.track(node);
            shortcodes.track(node);
            // Setting the message of the day isn't saying something.
            if (node.value !== "" && !typingMotd(node.value) && !typingPoll(node.value)) onTyping();
          }}
          onKeyDown={onKeyDown}
          onMouseDown={(event) => {
            if (event.button === 1) middleAt.current = performance.now();
          }}
          onPaste={(event) => {
            const selection = performance.now() - middleAt.current < MIDDLE_PASTE_MS;
            middleAt.current = Number.NEGATIVE_INFINITY;
            const plan = planPaste(event.clipboardData, { shell: clipboardImage !== undefined, selection, at: new Date() });
            if (plan.kind === "engine") {
              sayIfCut(event.currentTarget, event.clipboardData.getData("text/plain"));
              return;
            }
            event.preventDefault();
            if (plan.kind === "files") attach(plan.files);
            else if (clipboardImage) pasteThroughShell(clipboardImage, plan.words);
          }}
        />
        <span className="nx-composer-tools">
          {voiceMessage ? <IconButton icon="mic" label="Record a voice message" expanded={voiceMessage.state !== null} onClick={voiceMessage.open} /> : null}
          <IconButton icon="plus" label="Add a file" onClick={() => picker.current?.click()} />
          <span className="nx-composer-emoji-anchor" ref={emojiAnchor}>
            <IconButton icon="smile" label="Emoji" expanded={emoji} onClick={() => setEmoji((open) => !open)} />
            {emoji ? (
              <EmojiPicker
                custom={customEmoji}
                serverName={serverName}
                onPick={putEmoji}
                onClose={() => {
                  setEmoji(false);
                  box.current?.focus();
                }}
              />
            ) : null}
          </span>
          <IconButton icon="send" label="Send" tone="accent" disabled={saysNothing(draft) && ready.length === 0} onClick={submit} />
        </span>
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          aria-hidden="true"
          tabIndex={-1}
          onChange={(event) => {
            attach([...(event.target.files ?? [])]);
            event.target.value = "";
          }}
        />
      </div>

      {mentions.list}
      {shortcodes.list}

      {/* Only near the ceiling: a counter that is always on is a scold. */}
      {left <= 200 ? <p className="nx-composer-left">{left} characters left</p> : null}
    </form>
  );
});
