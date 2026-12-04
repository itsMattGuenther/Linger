import { type CSSProperties, memo, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Attachment } from "../../../generated/Attachment";
import type { LinkPreview } from "../../../generated/LinkPreview";
import type { Message } from "../../../generated/Message";
import type { MessageId } from "../../../generated/MessageId";
import type { ReactionGroup } from "../../../generated/ReactionGroup";
import type { User } from "../../../generated/User";
import { messageFontVar } from "../../../lib/fonts";
import { linkTargets, mentionHandles } from "../../../lib/markdown";
import { hasRoom, shownGroups } from "../../../lib/reactions";
import { ageOpacity, clockTime, fullTime, isoTime } from "../../../lib/time";
import type { LinkedCardWords } from "../../core/chat/linkedCard";
import { cardOnly, excerpt } from "../../core/chat/words";
import { Button, Icon, IconButton, Menu, type MenuAnchor, type MenuItem, Name } from "../../kit";
import { Attachments } from "./Attachments";
import { EditBox } from "./EditBox";
import { LinkCard, MessageLinkCard } from "./LinkCard";
import { PollCard, type PollActions } from "./PollCard";
import { startHold } from "../../core/hold";
import { followSaying } from "../../core/messageLinks";
import { onPhone } from "../../core/phone";
import { FloatingForm, ReportForm } from "./ReportBlock";
import { type CustomEmojiByName, type MentionLookup, MessageText } from "./MessageText";
import { QuickReactions, quickKeys, type ReactionKit, ReactionPicker, ReactionPills } from "./Reactions";
import { nameless } from "../../../lib/gone";
import "./MessageRow.css";

/** What a message row can ask for. Stable, so a scroll doesn't redraw rows (L-14). */
export interface MessageActions {
  reply: (message: Message) => void;
  /** Start or stop editing a message in place. */
  edit: (message: Message | null) => void;
  /** Save an edit. A refusal rejects with a sentence, shown on the message. */
  save: (message: Message, body: string) => Promise<void>;
  /** Delete. A refusal rejects with a sentence, shown on the message. */
  remove: (message: Message) => Promise<void>;
  jumpTo: (id: MessageId) => void;
  /**
   * Open a link: in the browser, or a message's link in the app (#993). A
   * message's link that can't be opened rejects with a sentence, shown on
   * the message.
   */
  openLink: (href: string) => void | Promise<void>;
  /** Copy the message's link (#993). Left out where the server has none to give. */
  copyLink?: (message: Message) => Promise<void>;
  openImage: (file: Attachment) => void;
  /** Hand a file to the browser to download; rejects when the browser couldn't be opened. */
  download: (file: Attachment) => Promise<void>;
  /** This row's links are on screen: ask the server about them, for their cards. */
  wantCards?: (urls: readonly string[]) => void;
  /** Open the card of whoever a name belongs to, beside the name (PPL-6); yours too (#271). */
  openPerson?: (user: User, anchor: { top: number; bottom: number; left: number }) => void;
  /** Pin a message or take its pin off (T-908). A refusal rejects with a sentence. */
  pin?: (message: Message, pinned: boolean) => Promise<void>;
  /**
   * Report somebody else's message to the host (T-1605): the host's name,
   * and sending it, which says null or what went wrong. Left out where
   * there's nobody to report to, as for the host.
   */
  report?: { host: string; cohosts?: boolean; send: (message: Message, note: string | null) => Promise<string | null> };
  /** Vote in a poll, and close one you asked (#474). Left out where there's no server to ask. */
  vote?: PollActions["vote"];
  closePoll?: PollActions["closePoll"];
  /**
   * Reactions (#485): leaving one, and what the picker needs. Left out where
   * they're off (a room the host turned them off in, or hidden on this
   * computer), which hides them too.
   */
  react?: ReactionKit;
}

/**
 * A message's link on this server as its card (#993): its words, `null` for
 * one drawn as a plain link to the server (a message this person can't
 * see), or `undefined` for a link that isn't a message's link here at all.
 */
export type MessageCards = (url: string) => LinkedCardWords | null | undefined;

const NO_PEOPLE: ReadonlyMap<string, User> = new Map();
const NO_GROUPS: readonly ReactionGroup[] = [];

/** Where a poll can't be answered, it says so rather than doing nothing. */
const NO_POLL: PollActions = {
  vote: () => Promise.reject(new Error("You can't vote from here.")),
  closePoll: () => Promise.reject(new Error("You can't close it from here.")),
};

/**
 * One message (docs/design/system.md, "The conversation"). A run's first
 * message has its author's name on a line of its own, with the time faint on
 * the right, and its words underneath, set in from the name (#295). Every
 * line of every message in the run starts on that one edge, whoever wrote it
 * and however long their name is, with nothing measured. A reply's quote sits
 * above the name and belongs to the reply (L-17).
 */
export const MessageRow = memo(function MessageRow({
  message,
  head,
  pending,
  author,
  quoted,
  quotedAuthor,
  me,
  canDelete,
  now,
  editing,
  flashing,
  previews,
  cards,
  mentions,
  emoji,
  mediaUrl,
  actions,
  people,
  gone,
}: {
  message: Message;
  head: boolean;
  pending: boolean;
  author: User | undefined;
  /** The message this one replies to, when it is loaded. */
  quoted: Message | undefined;
  quotedAuthor: User | undefined;
  me: User | null;
  /** You may delete it: it's yours, or you are the host or a co-host and it isn't the host's (#424). */
  canDelete: boolean;
  now: number;
  editing: boolean;
  flashing: boolean;
  previews: Readonly<Record<string, LinkPreview>>;
  /** Messages' links on this server, as cards (#993). Left out where there are none. */
  cards?: MessageCards;
  mentions: MentionLookup;
  /** The server's own emoji (#359). */
  emoji?: CustomEmojiByName;
  mediaUrl: (path: string) => string;
  actions: MessageActions;
  /** Everybody the server knows, for the voters on a poll (#474). */
  people?: ReadonlyMap<string, User>;
  /** Deleted accounts (#650): what they left says "Deleted account". */
  gone?: ReadonlySet<string>;
}) {
  const [menu, setMenu] = useState<{ anchor: MenuAnchor; confirming: boolean } | null>(null);
  // Reporting it to the host (T-1605): the form floats where the menu was.
  const [reporting, setReporting] = useState<MenuAnchor | null>(null);
  // What went wrong, and whether a clicked link said it (#993): a click
  // clears only a line a click left.
  const [problem, setProblem] = useState<{ words: string; link: boolean } | null>(null);
  // Clicks on its links, and anything else said there (`followSaying`).
  const turns = useRef(0);
  const trigger = useRef<HTMLElement | null>(null);
  // Picking a reaction (#485): where the picker floats from.
  const [picking, setPicking] = useState<MenuAnchor | null>(null);
  const smiley = useRef<HTMLElement | null>(null);

  const deleted = message.deleted_at !== null;
  const mine = me !== null && message.author_id === me.id;
  // The line written when somebody set the room's message of the day (#464):
  // who set it, and what to, quoted. It names nobody and isn't edited.
  const motd = message.motd === true;
  // A poll (#474): its card in place of its words, which are only there for
  // an app that doesn't know polls. It calls nobody, whoever it names.
  const poll = deleted ? null : (message.poll ?? null);
  const namesMe = me !== null && !deleted && !motd && poll === null && mentionHandles(message.body).includes(me.username);
  const links = deleted || editing || poll !== null ? [] : linkTargets(message.body);
  // A message's link on this server has its card from the start (#993),
  // so a row with only that in it is only the card, as for any link.
  const cardOf = (url: string) => cards?.(url);
  const justCard = cardOnly(message.body, links, (url) => cardOf(url) !== undefined || previews[url] !== undefined);
  // Pinned and edited, said after the words; or, for a message with none
  // (only pictures, a file, a voice message or a link's card), beside the
  // bottom of what it shows.
  const wordless = justCard || message.body.trim() === "";
  const marks =
    message.edited_at === null && message.pinned_at === null ? undefined : (
      <>
        {message.pinned_at === null ? null : (
          <span className="nx-msg-pinned" title="Pinned">
            <Icon name="pin" size="sm" />
            <span className="k-sr-only">pinned</span>
          </span>
        )}
        {message.edited_at === null ? null : <span className="nx-msg-edited">edited</span>}
      </>
    );
  // A message's link that can't be opened says why here (#993).
  const opener = actions.openLink;
  const sayLink = useCallback((words: string | null) => setProblem((now) => (words !== null ? { words, link: true } : now?.link === true ? null : now)), []);
  const openLink = useCallback((href: string) => followSaying(opener, href, turns, sayLink), [opener, sayLink]);
  // What it shows besides its words: files, then the links' cards.
  const shown = (
    <>
      <Attachments files={message.attachments} mediaUrl={mediaUrl} onOpenImage={actions.openImage} onDownload={actions.download} />
      {links.map((url) => {
        const card = cardOf(url);
        return card ? (
          <MessageLinkCard key={url} url={url} words={card} picture={card.picture === undefined ? undefined : mediaUrl(card.picture)} onOpen={openLink} />
        ) : (
          <LinkCard key={url} url={url} preview={card === null ? undefined : previews[url]} onOpen={openLink} />
        );
      })}
    </>
  );
  // Rows exist only while on screen (the list is virtualized), so this asks
  // about the links people can see and nothing further back. Keyed on the
  // joined list: the array is rebuilt every render.
  const linkKey = links.join(" ");
  const wantCards = actions.wantCards;
  useEffect(() => {
    if (linkKey !== "") wantCards?.(linkKey.split(" "));
  }, [linkKey, wantCards]);
  const who = author?.display_name ?? nameless(message.author_id, gone);

  const run = (work: Promise<void>): void => {
    turns.current += 1;
    setProblem(null);
    void work.catch((error: unknown) => setProblem({ words: error instanceof Error ? error.message : "Couldn't reach the server.", link: false }));
  };

  const closeMenu = (refocus: boolean) => {
    setMenu(null);
    if (refocus) trigger.current?.focus();
  };

  // Reactions (SPEC §4.8, #485). None on a message that's gone or not sent
  // yet; a server emoji that's been removed isn't drawn.
  const kit = actions.react;
  const canReact = kit !== undefined && !deleted && !pending;
  const groups = kit === undefined || deleted ? NO_GROUPS : shownGroups(message.reactions, kit.byId);
  const roomForMore = hasRoom(groups);
  const meId = me?.id ?? null;
  const mineKeys = new Set(groups.filter((group) => meId !== null && group.user_ids.includes(meId)).map((group) => group.key));
  const toggle = (key: string, on: boolean) => {
    if (kit) run(kit.toggle(message, key, on));
  };
  const closePicker = useCallback((refocus: boolean) => {
    setPicking(null);
    if (refocus) smiley.current?.focus();
  }, []);

  // On the phone a message is held for its actions (SPEC §4.15): there's no
  // hovering for the ··· button, and holding can't select its words, so
  // Copy text is one of them.
  const phone = onPhone();
  const holdable = phone && !deleted && !editing && !pending;
  const self = useRef<HTMLDivElement | null>(null);
  const openHere = () => {
    const box = self.current?.getBoundingClientRect();
    if (box) setMenu({ anchor: { top: box.top, left: box.left, right: box.right, bottom: box.bottom }, confirming: false });
  };
  // Held the way a reaction pill is (#573): the iPhone's web view sends no
  // long-press of its own (`contextmenu`) for a finger, so the hold is
  // timed here (#686). Android's, which does come, is the same hold.
  const [press] = useState(() => startHold(() => openHere()));
  // Forgotten when the row goes, and when it can't be held any more.
  useEffect(() => () => press.stop(), [press, holdable]);
  // A finger on the message itself: not on a pill, which is held for who
  // left it, nor on what floats from the message (its sheet, the picker,
  // the report form), drawn elsewhere on the page but still its children.
  const heldHere = (target: EventTarget): boolean =>
    target instanceof Element && self.current?.contains(target) === true && target.closest(".nx-react-pill") === null;
  const words = message.body.trim();
  const items: MenuItem[] = menu?.confirming
    ? [
        {
          id: "delete-for-good",
          label: "Delete for good",
          icon: "close",
          tone: "danger",
          onSelect: () => {
            closeMenu(true);
            run(actions.remove(message));
          },
        },
        { id: "keep", label: "Keep it", icon: "check", onSelect: () => closeMenu(true) },
      ]
    : [
        {
          id: "reply",
          label: "Reply",
          icon: "message",
          onSelect: () => {
            closeMenu(false);
            actions.reply(message);
          },
        },
        ...(phone && words !== ""
          ? [
              {
                id: "copy",
                label: "Copy text",
                icon: "copy" as const,
                onSelect: () => {
                  closeMenu(false);
                  void navigator.clipboard?.writeText(message.body).catch(() => undefined);
                },
              },
            ]
          : []),
        // A message's link (#993), for sending somebody straight to it.
        ...(actions.copyLink && !pending
          ? [
              {
                id: "copy-link",
                label: "Copy link",
                icon: "link" as const,
                onSelect: () => {
                  closeMenu(true);
                  if (actions.copyLink) run(actions.copyLink(message));
                },
              },
            ]
          : []),
        // On a board a post is pinned, by its opening; a reply never is on
        // its own (SPEC §4.21), so it isn't offered.
        ...(actions.pin && !pending && message.post_id === undefined
          ? [
              {
                id: "pin",
                label: message.pinned_at === null ? "Pin" : "Unpin",
                icon: "pin" as const,
                onSelect: () => {
                  closeMenu(true);
                  if (actions.pin) run(actions.pin(message, message.pinned_at === null));
                },
              },
            ]
          : []),
        ...(mine && !motd && poll === null
          ? [
              {
                id: "edit",
                label: "Edit",
                icon: "pencil" as const,
                onSelect: () => {
                  closeMenu(false);
                  actions.edit(message);
                },
              },
            ]
          : []),
        ...(canDelete
          ? [{ id: "delete", label: "Delete", icon: "close" as const, tone: "danger" as const, onSelect: () => setMenu((open) => (open ? { ...open, confirming: true } : open)) }]
          : []),
        // Last, and plain: there, not loud (T-1605).
        ...(actions.report && !mine
          ? [
              {
                id: "report",
                label: "Report to host…",
                icon: "flag" as const,
                onSelect: () => {
                  const anchor = menu?.anchor ?? null;
                  closeMenu(false);
                  setReporting(anchor);
                },
              },
            ]
          : []),
      ];

  const reply = !deleted && message.reply_to !== null;

  return (
    <div
      ref={self}
      className="nx-msg"
      onPointerDown={
        holdable
          ? (event) => {
              // Any other press, a mouse's included, starts afresh: the
              // click after it is somebody's tap.
              if (event.pointerType === "mouse" || !heldHere(event.target)) press.stop();
              else press.down(event.pointerId, event.clientX, event.clientY);
            }
          : undefined
      }
      onPointerMove={holdable ? (event) => press.move(event.pointerId, event.clientX, event.clientY) : undefined}
      onPointerUp={holdable ? (event) => press.end(event.pointerId) : undefined}
      // The browser took the finger over to scroll the conversation.
      onPointerCancel={holdable ? (event) => press.end(event.pointerId) : undefined}
      // The mouse-down and click a web view makes up as a held finger lifts
      // (Chromium's does, an iPhone's may) land where it was, on the sheet
      // that rose under it by then: not a tap on one of its actions. One
      // from the keyboard (no presses, `detail` 0) always is a tap.
      onMouseDownCapture={
        holdable
          ? (event) => {
              if (press.afterHold()) event.preventDefault();
            }
          : undefined
      }
      onClickCapture={
        holdable
          ? (event) => {
              if (event.detail === 0 || !press.takeClick()) return;
              event.preventDefault();
              event.stopPropagation();
            }
          : undefined
      }
      onContextMenu={
        holdable
          ? (event) => {
              event.preventDefault();
              if (!press.now() && heldHere(event.target)) openHere();
            }
          : undefined
      }
      data-head={head ? "yes" : undefined}
      data-reply={reply ? "yes" : undefined}
      data-pending={pending ? "yes" : undefined}
      data-names-me={namesMe ? "yes" : undefined}
      data-motd={motd ? "yes" : undefined}
      data-flash={flashing ? "yes" : undefined}
      data-menu={menu || picking ? "yes" : undefined}
      data-message={message.id}
    >
      {reply ? <Quote target={quoted} author={quotedAuthor} gone={gone} onJump={actions.jumpTo} /> : null}

      {head ? (
        // The name on a line of its own at the start of a run, with no colon
        // (#295). Later messages in the run are only their words.
        <span className="nx-msg-who">
          {author && actions.openPerson ? (
            <button
              type="button"
              className="nx-msg-person"
              aria-haspopup="dialog"
              onClick={(event) => {
                const box = event.currentTarget.getBoundingClientRect();
                actions.openPerson?.(author, { top: box.top, bottom: box.bottom, left: box.left });
              }}
            >
              <Name person={author} size="body" />
            </button>
          ) : author ? (
            <Name person={author} size="body" />
          ) : (
            <span className="nx-msg-someone">{who}</span>
          )}
          {motd ? <span className="nx-msg-did">set the message of the day</span> : null}
        </span>
      ) : null}

      <div className="nx-msg-body" style={bodyStyle(ageOpacity(message.created_at, now), author)}>
        {deleted ? (
          <p className="nx-msg-gone">deleted</p>
        ) : poll !== null ? (
          <>
            <PollCard
              message={message}
              poll={poll}
              people={people ?? NO_PEOPLE}
              me={me}
              now={now}
              actions={actions.vote && actions.closePoll ? { vote: actions.vote, closePoll: actions.closePoll } : NO_POLL}
            />
            {marks === undefined ? null : <p className="nx-msg-marks">{marks}</p>}
          </>
        ) : editing ? (
          <EditBox message={message} emoji={emoji} onSave={(body) => actions.save(message, body)} onDone={() => actions.edit(null)} />
        ) : justCard ? null : (
          <Fold id={message.id}>
            <MessageText source={message.body} mentions={mentions} emoji={emoji} onOpenLink={openLink} trailing={wordless ? undefined : marks} writtenAt={message.created_at} />
          </Fold>
        )}
        {deleted || editing || poll !== null ? null : wordless && marks !== undefined ? (
          <div className="nx-msg-tail">
            <div className="nx-msg-tail-shown">{shown}</div>
            <p className="nx-msg-marks">{marks}</p>
          </div>
        ) : (
          shown
        )}
        {canReact && kit && !editing ? (
          <ReactionPills
            groups={groups}
            meId={meId}
            people={people ?? NO_PEOPLE}
            gone={gone}
            kit={kit}
            onToggle={toggle}
            onAdd={roomForMore ? setPicking : undefined}
          />
        ) : null}
        {problem ? (
          <p className="nx-msg-problem" role="alert">
            {problem.words}
          </p>
        ) : null}
      </div>

      <time className="nx-msg-time" dateTime={isoTime(message.created_at)} title={fullTime(message.created_at)}>
        {pending ? "sending" : clockTime(message.created_at)}
      </time>

      <span className="nx-msg-actions">
        {canReact && !editing && !phone ? (
          <span
            ref={(node) => {
              smiley.current = node?.querySelector("button") ?? null;
            }}
          >
            <IconButton
              icon="react"
              label={`React to ${who}'s message`}
              size="sm"
              expanded={picking !== null}
              onClick={(event) => {
                const box = event.currentTarget.getBoundingClientRect();
                setPicking((open) => (open ? null : { top: box.top, left: box.left, right: box.right, bottom: box.bottom }));
              }}
            />
          </span>
        ) : null}
        {deleted || editing || pending ? null : (
          <span
            ref={(node) => {
              trigger.current = node?.querySelector("button") ?? null;
            }}
          >
            <IconButton
              icon="more"
              label={`Actions for ${who}'s message`}
              size="sm"
              expanded={menu !== null}
              onClick={(event) => {
                const box = event.currentTarget.getBoundingClientRect();
                setMenu((open) => (open ? null : { anchor: { top: box.top, left: box.left, right: box.right, bottom: box.bottom }, confirming: false }));
              }}
            />
          </span>
        )}
      </span>

      {menu ? (
        <Menu
          label={`Actions for ${who}'s message`}
          items={items}
          anchor={menu.anchor}
          onClose={(reason) => closeMenu(reason === "escape" || reason === "tab")}
          sheet={
            phone
              ? {
                  head: `${who}: ${excerpt(message.body) || "a file"}`,
                  top:
                    canReact && kit && !menu.confirming ? (
                      <QuickReactions
                        kit={kit}
                        keys={roomForMore ? quickKeys(kit) : groups.map((group) => group.key)}
                        mine={mineKeys}
                        onPick={(key) => {
                          closeMenu(false);
                          toggle(key, !mineKeys.has(key));
                        }}
                        onMore={
                          roomForMore
                            ? () => {
                                const anchor = menu.anchor;
                                closeMenu(false);
                                setPicking(anchor);
                              }
                            : undefined
                        }
                      />
                    ) : undefined,
                }
              : undefined
          }
        />
      ) : null}
      {picking && kit ? (
        <ReactionPicker
          anchor={picking}
          who={who}
          kit={kit}
          full={roomForMore ? null : groups}
          meId={meId}
          onPick={(key) => {
            closePicker(true);
            toggle(key, !mineKeys.has(key));
          }}
          onClose={closePicker}
        />
      ) : null}
      {reporting && actions.report ? (
        <FloatingForm
          anchor={reporting}
          label={`Report ${who}'s message`}
          onClose={() => {
            setReporting(null);
            trigger.current?.focus();
          }}
        >
          <ReportForm
            who={who}
            excerpt={message.body}
            host={actions.report.host}
            cohosts={actions.report.cohosts}
            onSend={(note) => actions.report?.send(message, note) ?? Promise.resolve("Reporting isn't available here.")}
            onDone={() => {
              setReporting(null);
              trigger.current?.focus();
            }}
          />
        </FloatingForm>
      ) : null}
    </div>
  );
});

/** The line above a reply saying what it answers. It jumps there when loaded. */
function Quote({
  target,
  author,
  gone,
  onJump,
}: {
  target: Message | undefined;
  author: User | undefined;
  gone: ReadonlySet<string> | undefined;
  onJump: (id: MessageId) => void;
}) {
  if (target === undefined) {
    return (
      <p className="nx-quote" data-missing="yes">
        <span className="nx-quote-mark" aria-hidden="true">
          ↩
        </span>
        <span className="nx-quote-text">an earlier message</span>
      </p>
    );
  }
  const who = author?.display_name ?? nameless(target.author_id, gone);
  const words = target.deleted_at !== null ? "deleted" : excerpt(target.body) || "a file";
  return (
    <button type="button" className="nx-quote" aria-label={`Replying to ${who}: ${words}. Go to it.`} onClick={() => onJump(target.id)}>
      <span className="nx-quote-mark" aria-hidden="true">
        ↩
      </span>
      <span className="nx-quote-text">
        {author ? <Name person={author} size="inline" /> : who} <span className="nx-quote-words">{words}</span>
      </span>
    </button>
  );
}

/**
 * A message body's look: how far it has faded with age, and the sender's
 * message face (NAME-3), which is only ever one of the four sans faces
 * (`messageFontVar`); nothing else about a message is styleable (SPEC §4.5).
 */
function bodyStyle(age: number, author: User | undefined): CSSProperties {
  return { "--age": age, "--msg-font": messageFontVar(author?.style.msg_font_key) } as CSSProperties;
}

/**
 * Messages unfolded in this window, by id (#304). Kept outside the rows: the
 * list only draws the rows near the view, so a row scrolled away is thrown
 * out and drawn again later, and it should come back as it was left.
 */
const unfolded = new Set<MessageId>();

/**
 * A message's words, folded when they're drawn taller than `--message-fold`
 * (twenty lines): the first twenty, fading out, and Show all under them
 * (#304). Only the words fold, never a picture or a card. Nothing is taken
 * out of the page, so a screen reader reads the whole message and copying
 * copies all of it; the fold is only how much is drawn. It's measured as
 * drawn, so a long paragraph folds as well as many short lines, and again
 * when the window's width changes.
 */
function Fold({ id, children }: { id: MessageId; children: ReactNode }) {
  const box = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(() => unfolded.has(id));
  const [tall, setTall] = useState(false);
  useLayoutEffect(() => {
    const node = box.current;
    // Unfolded, it was tall to be unfolded; there's nothing to measure.
    if (!node || open) return;
    const measure = () => setTall(node.scrollHeight > node.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    if (node.firstElementChild) observer.observe(node.firstElementChild);
    return () => observer.disconnect();
  }, [open]);
  const toggle = () => {
    const next = !open;
    if (next) unfolded.add(id);
    else unfolded.delete(id);
    setOpen(next);
  };
  return (
    <>
      <div ref={box} className="nx-msg-fold" data-open={open ? "yes" : undefined} data-tall={tall ? "yes" : undefined}>
        {children}
      </div>
      {tall || open ? (
        <span className="nx-msg-fold-toggle">
          <Button size="sm" variant="quiet" icon={open ? "up" : "down"} onClick={toggle}>
            {open ? "Show less" : "Show all"}
          </Button>
        </span>
      ) : null}
    </>
  );
}

