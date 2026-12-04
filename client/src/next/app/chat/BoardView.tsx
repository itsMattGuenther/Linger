/**
 * A board (SPEC §4.21): its list of posts, the header inside one post, and
 * the top of New post. The conversation inside a post, its typing line and
 * its box are a room's (ChatView); these are the parts a room doesn't have.
 *
 * No number anywhere. A post with something new in it is bold, and a board
 * nobody has posted on yet says so in one line.
 */
import { useVirtualizer } from "@tanstack/react-virtual";
import { memo, useEffect, useRef, useState } from "react";
import type { MessageId } from "../../../generated/MessageId";
import type { PostRow } from "../../core/chat/board";
import { onPhone } from "../../core/phone";
import { Button, Icon, IconButton, Menu, type MenuAnchor, type MenuItem, Name, TextField } from "../../kit";
import type { PostHead } from "../../core/chat/board";
import { FloatingForm } from "./ReportBlock";
import "./ReportBlock.css";
import "./BoardView.css";

/** A board's list of posts, as the pane hands it over. */
export interface BoardList {
  /** The board's name, for the words around the list. */
  name: string;
  rows: readonly PostRow[];
  /** The first page has come. */
  loaded: boolean;
  /** Every post is held. */
  end: boolean;
  /** A page didn't come. */
  failed: boolean;
  onMore: () => void;
  onRetry: () => void;
  onOpen: (post: MessageId) => void;
  /** An archived board says so, in place of New post (SPEC §4.21); null for any other. */
  archived?: string | null;
  /** Start a post: only where the board takes new ones (an archived one doesn't). */
  onNew?: () => void;
}

/** Roughly a row's height, until each is measured. */
const ROW_ESTIMATE = 64;
/** How near the end of what's held the next page is asked for, in rows. */
const MORE_WITHIN = 10;

/**
 * The posts, newest activity first with the pinned ones on top (SPEC
 * §4.21), drawn as they come into view and asked for a page at a time.
 */
export function BoardPosts({ list }: { list: BoardList }) {
  const scroller = useRef<HTMLDivElement | null>(null);
  const { rows, loaded, end, failed, onMore } = list;
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW_ESTIMATE,
    getItemKey: (index) => rows[index]?.id ?? index,
    overscan: 6,
  });
  const items = virtualizer.getVirtualItems();
  const lastShown = items[items.length - 1]?.index ?? -1;
  useEffect(() => {
    if (loaded && !end && !failed && lastShown >= rows.length - MORE_WITHIN) onMore();
  }, [loaded, end, failed, lastShown, rows.length, onMore]);

  const empty = loaded && end && rows.length === 0;
  return (
    <div className="nx-board">
      <div className="nx-board-labels" aria-hidden={empty ? true : undefined}>
        <span className="nx-board-label">Posts</span>
        {empty ? null : <span className="nx-board-label">Newest activity first</span>}
      </div>
      {list.archived ? (
        <p className="nx-board-line" role="status">
          {list.archived}
        </p>
      ) : null}
      <div ref={scroller} className="nx-board-scroll" role="region" aria-label={`Posts in ${list.name}`}>
        {empty ? (
          <p className="nx-board-line">Nothing's been posted on {list.name} yet.</p>
        ) : (
          <ul className="nx-board-rows" style={{ height: virtualizer.getTotalSize() }}>
            {items.map((item) => {
              const row = rows[item.index];
              if (!row) return null;
              return (
                <li key={item.key} className="nx-board-item" data-index={item.index} ref={virtualizer.measureElement} style={{ transform: `translateY(${item.start}px)` }}>
                  <PostItem row={row} onOpen={list.onOpen} />
                </li>
              );
            })}
          </ul>
        )}
        {!loaded && !failed ? <p className="nx-board-line">Getting the posts…</p> : null}
        {failed ? (
          <p className="nx-board-line" role="alert">
            Couldn't get the posts.{" "}
            <Button size="sm" variant="secondary" onClick={list.onRetry}>
              Try again
            </Button>
          </p>
        ) : null}
        {loaded && end && rows.length > 0 && !rows.some((row) => row.fresh) ? <p className="nx-board-line">Everything here stays put. There's nothing to catch up on.</p> : null}
      </div>
    </div>
  );
}

/**
 * One post's row: its title, who started it, who replied last and when. Bold
 * while something in it is new. A post somebody you blocked started is one
 * grey line in its place, with the block mark in the pin's slot, never bold,
 * and opens as any post does (PROTOCOL §4, "Block").
 */
const PostItem = memo(function PostItem({ row, onOpen }: { row: PostRow; onOpen: (post: MessageId) => void }) {
  if (row.blocked !== null) {
    return (
      <button type="button" className="nx-post-row" data-blocked="yes" aria-label={[row.blocked, row.pinned ? "pinned" : null, row.when].filter((part) => part !== null).join(", ")} onClick={() => onOpen(row.id)}>
        <span className="nx-post-pin">
          <Icon name="block" size="sm" />
        </span>
        <span className="nx-post-text">
          <span className="nx-post-title">{row.blocked}</span>
        </span>
        <span className="nx-post-when">{row.when}</span>
      </button>
    );
  }
  const title = row.title ?? "Deleted post";
  const label = [
    row.pinned ? `${title}, pinned` : title,
    row.fresh ? "something new" : null,
    row.starter ? `started by ${row.starter.display_name}` : null,
    row.last ? `${row.last.display_name} replied last` : null,
    row.when,
  ]
    .filter((part) => part !== null)
    .join(", ");
  return (
    <button type="button" className="nx-post-row" data-fresh={row.fresh ? "yes" : undefined} data-deleted={row.deleted ? "yes" : undefined} aria-label={label} onClick={() => onOpen(row.id)}>
      <span className="nx-post-pin">{row.pinned ? <Icon name="pin" size="sm" /> : null}</span>
      <span className="nx-post-text">
        <span className="nx-post-title">{title}</span>
        <span className="nx-post-who">
          {row.starter ? (
            <>
              <Name person={row.starter} size="meta" /> started it
            </>
          ) : (
            "Started by a deleted account"
          )}
          {row.last ? (
            <>
              <span className="nx-post-dot" aria-hidden="true">
                ·
              </span>
              <Name person={row.last} size="meta" /> replied
            </>
          ) : null}
        </span>
      </span>
      <span className="nx-post-when">{row.when}</span>
    </button>
  );
});

/** What the header inside a post can do. */
export interface PostHeaderProps {
  /** The board, for the way back to its list. */
  board: string;
  /** The post, or null while it hasn't come. */
  post: PostHead | null;
  /** Deleted whole, by the host or a co-host: nothing left to show. */
  gone: boolean;
  onBack: () => void;
  /** Pin the post or take its pin off: anybody, any time (SPEC §4.21). */
  onPin?: (pinned: boolean) => Promise<void>;
  /** Change its title: whoever started it, while it isn't deleted. */
  onRetitle?: (title: string) => Promise<void>;
  /** Copy its link, on a server with message links (#993). */
  onCopyLink?: () => Promise<void>;
  /** Delete it and every reply in it: the host's and the co-hosts'. Resolves null, or the problem in words. */
  onDeleteAll?: () => Promise<string | null>;
}

/**
 * The top of a post: the way back to the board, the post's title, who
 * started it and when, and its menu. On the phone (#992) it's the same, laid
 * out for a narrow screen in `BoardView.css`, and the title bar's Back is the
 * way back to the board.
 */
export function PostHeader({ board, post, gone, onBack, onPin, onRetitle, onCopyLink, onDeleteAll }: PostHeaderProps) {
  // Until the post itself comes (opened from a search hit or a link), a
  // neutral title: never "Deleted post", which it may well not be. One
  // somebody you blocked started says so in its title's place, as its row does.
  const title = gone ? "Deleted post" : post === null ? "A post" : (post.blocked ?? post.title ?? "Deleted post");
  const blocked = !gone && post !== null && post.blocked !== null;
  const more = useRef<HTMLSpanElement | null>(null);
  const [menu, setMenu] = useState<MenuAnchor | null>(null);
  const [form, setForm] = useState<{ kind: "retitle" | "delete"; anchor: MenuAnchor } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const backToMore = () => more.current?.querySelector("button")?.focus();
  const run = (work: Promise<void>) => {
    setProblem(null);
    void work.catch((error: unknown) => setProblem(error instanceof Error ? error.message : "That didn't work. Try again."));
  };
  const items: MenuItem[] = [];
  if (post && !gone && onPin) items.push({ id: "pin", label: post.pinned ? "Unpin post" : "Pin post", icon: "pin", onSelect: () => (setMenu(null), run(onPin(!post.pinned))) });
  if (post && !gone && post.title !== null && post.mine && onRetitle) items.push({ id: "retitle", label: "Edit title", icon: "pencil", onSelect: () => (setForm(menu ? { kind: "retitle", anchor: menu } : null), setMenu(null)) });
  if (post && !gone && onCopyLink) items.push({ id: "link", label: "Copy link", icon: "link", onSelect: () => (setMenu(null), run(onCopyLink())) });
  if (post && !gone && onDeleteAll) items.push({ id: "delete", label: "Delete post and replies…", icon: "close", tone: "danger", onSelect: () => (setForm(menu ? { kind: "delete", anchor: menu } : null), setMenu(null)) });
  const label = `More for ${post === null ? "this post" : title}`;

  return (
    <header className="nx-post-head">
      <button type="button" className="nx-post-back" aria-label={`Back to ${board}`} onClick={onBack}>
        <Icon name="back" size="sm" />
        <span>{board}</span>
      </button>
      <div className="nx-post-headline">
        {blocked ? (
          <span className="nx-post-headblock">
            <Icon name="block" size="sm" />
          </span>
        ) : null}
        <h2
          className="nx-post-headtitle"
          data-deleted={gone || post?.deleted === true ? "yes" : undefined}
          data-blocked={blocked ? "yes" : undefined}
          data-pending={!gone && post === null ? "yes" : undefined}
        >
          {title}
        </h2>
        {post?.pinned && !gone ? (
          <span className="nx-post-headpin" title="Pinned">
            <Icon name="pin" size="sm" />
            <span className="k-sr-only">Pinned</span>
          </span>
        ) : null}
        {post && !gone ? (
          <span className="nx-post-started">
            {/* Their grey line names them already: only when it was started. */}
            {blocked ? `started ${post.started}` : `started by ${post.starter ? post.starter.display_name : "a deleted account"}, ${post.started}`}
          </span>
        ) : (
          <span className="nx-pane-fill" />
        )}
        {items.length > 0 ? (
          <span ref={more} className="nx-post-more">
            <IconButton
              icon="more"
              label={label}
              size="sm"
              expanded={menu !== null || form !== null}
              onClick={(event) => {
                const box = event.currentTarget.getBoundingClientRect();
                setMenu((open) => (open ? null : { top: box.top, left: box.left, right: box.right, bottom: box.bottom }));
              }}
            />
          </span>
        ) : null}
      </div>
      {problem ? (
        <p className="nx-post-problem" role="alert">
          {problem}
        </p>
      ) : null}
      {menu ? (
        <Menu
          label={label}
          items={items}
          anchor={menu}
          onClose={(reason) => {
            setMenu(null);
            if (reason === "escape" || reason === "tab") backToMore();
          }}
          sheet={onPhone() ? { head: title } : undefined}
        />
      ) : null}
      {form?.kind === "delete" && onDeleteAll ? (
        <FloatingForm anchor={form.anchor} label="Delete post and replies" onClose={() => (setForm(null), backToMore())}>
          <DeleteAllForm onDelete={onDeleteAll} onDone={() => (setForm(null), backToMore())} onDeleted={() => setForm(null)} />
        </FloatingForm>
      ) : null}
      {form?.kind === "retitle" && onRetitle && post?.title ? (
        <FloatingForm anchor={form.anchor} label="Edit title" onClose={() => (setForm(null), backToMore())}>
          <RetitleForm title={post.title} onSave={onRetitle} onDone={() => (setForm(null), backToMore())} />
        </FloatingForm>
      ) : null}
    </header>
  );
}

/**
 * The question before a post and every reply in it go (SPEC §4.21), in the
 * SPEC's own words. It opens on Cancel, so a stray Enter doesn't take it.
 */
function DeleteAllForm({ onDelete, onDone, onDeleted }: { onDelete: () => Promise<string | null>; onDone: () => void; onDeleted: () => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const box = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    box.current?.querySelector("button")?.focus();
  }, []);
  const go = async () => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    const said = await onDelete();
    setBusy(false);
    if (said === null) onDeleted();
    else setProblem(said);
  };
  return (
    <div ref={box} className="nx-report" role="group" aria-label="Delete post and replies">
      <p className="nx-report-lead">Delete this post and every reply in it? Everybody's replies go too, and this can't be undone.</p>
      {problem ? (
        <p className="nx-report-problem" role="alert">
          {problem}
        </p>
      ) : null}
      <div className="nx-report-buttons">
        <Button variant="secondary" size="md" onClick={onDone}>
          Cancel
        </Button>
        <Button variant="danger" size="md" icon="close" busy={busy} onClick={() => void go()}>
          Delete post and replies
        </Button>
      </div>
    </div>
  );
}

/** A post's title, changed by whoever started it: one line, up to 120 characters (PROTOCOL §4). */
function RetitleForm({ title, onSave, onDone }: { title: string; onSave: (title: string) => Promise<void>; onDone: () => void }) {
  const [value, setValue] = useState(title);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const save = async () => {
    const next = value.trim();
    if (busy) return;
    if (next === "") {
      setProblem("Give the post a title.");
      return;
    }
    if (next === title) {
      onDone();
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      await onSave(next);
      onDone();
    } catch (error: unknown) {
      setProblem(error instanceof Error ? error.message : "Couldn't change the title.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="nx-report" role="group" aria-label="Edit title">
      <TextField label="Title" value={value} onChange={setValue} maxLength={MAX_TITLE} autoFocus onEnter={() => void save()} error={problem ?? undefined} />
      <div className="nx-report-buttons">
        <Button variant="secondary" size="md" onClick={onDone}>
          Cancel
        </Button>
        <Button variant="primary" size="md" busy={busy} onClick={() => void save()}>
          Save
        </Button>
      </div>
    </div>
  );
}

/** The longest a post's title is (PROTOCOL §4, `limits::MAX_POST_TITLE_CHARS`). */
export const MAX_TITLE = 120;

/**
 * The top of New post (SPEC §4.21): the way back, and the title, one line
 * of up to 120 characters. The opening message is written in the box
 * underneath, with files if you like, and the two go as one.
 */
export function NewPostHead({ board, title, onTitle, onBack, focus }: { board: string; title: string; onTitle: (title: string) => void; onBack: () => void; focus: number }) {
  const field = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    field.current?.querySelector("input")?.focus();
  }, [focus]);
  return (
    <header className="nx-post-head" data-new="yes">
      <button type="button" className="nx-post-back" aria-label={`Back to ${board}`} onClick={onBack}>
        <Icon name="back" size="sm" />
        <span>{board}</span>
      </button>
      <div ref={field} className="nx-post-newtitle">
        <TextField label="Title" hideLabel placeholder="Title" value={title} onChange={(value) => onTitle(value.replace(/[\r\n]+/g, " "))} maxLength={MAX_TITLE} size="lg" />
      </div>
      <p className="nx-post-newhint">Then write the first message below. Replies go under it, oldest first.</p>
    </header>
  );
}
