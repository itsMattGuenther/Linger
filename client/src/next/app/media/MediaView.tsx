import { type KeyboardEvent, type SetStateAction, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Attachment } from "../../../generated/Attachment";
import type { MediaItem } from "../../../generated/MediaItem";
import type { MediaKind } from "../../../generated/MediaKind";
import type { MessageId } from "../../../generated/MessageId";
import type { RoomId } from "../../../generated/RoomId";
import type { UserId } from "../../../generated/UserId";
import { renderAs, storageDetail, storageLine } from "../../../lib/media";
import { TYPING_PAUSE_MS } from "../../../lib/search";
import {
  isFiltered,
  keepLine,
  KINDS,
  leavingLine,
  MEDIA_PAGE,
  mediaAsk,
  mediaEmpty,
  mediaOrder,
  NO_FILTERS,
  starLine,
  tileLine,
  type MediaFilters,
  type TileLine,
} from "../../core/media";
import { downloadFailedLine, downloadWay, gettingLine } from "../../core/download";
import { followSaying } from "../../core/messageLinks";
import { merge, type Stream } from "../../core/pages";
import { EVERY_SERVER, inScope, startScope, type ViewServer } from "../../core/scope";
import { directory, personChoices } from "../../core/search";
import { Button, Icon, IconButton, type IconName, Name, Select, TextField } from "../../kit";
import { ServerMark, ServerScope } from "../ServerScope";
import "./MediaView.css";

/** A server as the media view sees it. */
export interface MediaServer extends ViewServer {
  /** How many days it keeps a file, or null for good; left out while it hasn't said. */
  expiryDays?: number | null;
  /**
   * Old files go only when it needs the room (#583). Left out while it
   * hasn't said, and by a server from before, which can't say what's
   * leaving soon either.
   */
  whenFull?: boolean;
  /** How much its files take up, of how much it allows (SRV-7); left out while it hasn't said. */
  storage?: { used: number; limit: number };
  /** Whether it answers a message's link (#993); left out while it hasn't said. */
  messageLinks?: boolean;
  /**
   * Whether its connection is up, as the list says (ready). Left out: it is.
   * Coming back up with its last page refused is a reason to ask again:
   * nothing else would (#1007).
   */
  online?: boolean;
  /** Whether it has boards, whose files its pages then hold (SPEC §4.21). Left out: it hasn't. */
  boards?: boolean;
}

/** One page asked of one server. */
export interface MediaAsk {
  kind: MediaKind | null;
  author: UserId | null;
  /** The first and last moments of the range, in ms, inclusive; null for open-ended. */
  since: number | null;
  until: number | null;
  /** Only what would go next (#583). */
  leaving: boolean;
  /** The last item's cursor, for the page after it; null for the first. */
  before: string | null;
  limit: number;
}

export interface MediaViewProps {
  /** The servers you're on, in the list's order. */
  servers: readonly MediaServer[];
  /** The server it was opened from, to start on. Left out: every server, or the only one. */
  startOn?: string;
  /** Ask one server for a page: starred first, then newest, or what went wrong in words. */
  media: (server: string, ask: MediaAsk) => Promise<readonly MediaItem[] | string>;
  /** Star a file or take its star off. Resolves once the server has answered: null when it took it, or what went wrong in words. */
  star: (server: string, attachmentId: string, starred: boolean) => Promise<string | null>;
  /** A path a server gave, as a full address on its media origin. */
  mediaUrl: (server: string, path: string) => string;
  /** Go to the message and moment an item came from (MEDIA-4, CONV-17). */
  onOpenItem: (server: string, roomId: RoomId, messageId: MessageId) => void;
  /**
   * Open a link from a server's collection: its own page, in the browser, or
   * a message's link to that same server at its message (#993). One that
   * can't be opened rejects with a sentence, which the status line says.
   */
  onOpenLink: (server: string, url: string) => void | Promise<void>;
  /** Whether a link in a server's collection opens a message in the app rather than a page in the browser (#993). Left out: none does. */
  opensHere?: (server: string, url: string) => boolean;
  /**
   * Save a file through the system: the browser, or on an iPhone the share
   * sheet (#703). Resolves once it's there, and rejects when it couldn't be.
   */
  onDownload: (server: string, file: Attachment) => Promise<void>;
}

const OFFLINE = "Couldn't reach the server.";

/**
 * Whether a server can say what's leaving soon (#583): one new enough to
 * say how it keeps files, and that lets old ones go at all.
 */
function saysLeaving(place: MediaServer | undefined): boolean {
  if (place?.whenFull === undefined) return false;
  return place.whenFull || (place.expiryDays !== null && place.expiryDays !== undefined);
}
const NOBODY = directory({ me: null, users: [], rooms: [] });

/** An item's key, across servers. The links in one message share a cursor, so a link's address is part of it. */
function keyOf(server: string, item: MediaItem): string {
  return `${server}|${item.kind}|${item.cursor}|${item.link?.url ?? ""}`;
}

const GLYPH: Record<MediaKind, IconName> = { image: "media", video: "play", audio: "audio", file: "file", link: "link", pin: "message" };

/**
 * The media collection (SPEC §4.4, parity MEDIA-1…6), as a pane that fills
 * whatever holds it. The host draws its title bar; this owns the filters and
 * the grid.
 *
 * Everything shared, starred first and then newest, narrowed by kind, person
 * and dates. Every tile leads back to its message. A star lights only once
 * the server has taken it, and a starred tile stays where it is until the
 * next load: moving it from under the pointer would lose your place. With
 * several servers it looks through one or all of them, and each tile then
 * says which server it's from.
 *
 * Keyboard: the arrows, Home and End move through the tiles, and Enter opens
 * one. Only one tile, and its buttons, are in the tab order at a time.
 */
export function MediaView({ servers, startOn, media, star, mediaUrl, onOpenItem, onOpenLink, opensHere, onDownload }: MediaViewProps) {
  const [scope, setScope] = useState(() => startScope(servers, startOn));
  const [filters, setFilters] = useState<MediaFilters>(NO_FILTERS);
  const [streams, setStreams] = useState<ReadonlyMap<string, Stream<MediaItem>> | null>(null);
  // Loading from the start: the first page is asked for as soon as it mounts.
  const [loading, setLoading] = useState(true);
  const [problems, setProblems] = useState<readonly { server: string | null; words: string }[]>([]);
  // What the last star said, until the next thing happens; or why a
  // message's link couldn't be opened (#993), which a click clears.
  const [said, setSaidNow] = useState<{ words: string; problem: boolean; link?: true } | null>(null);
  // Clicks on links, and anything else said (`followSaying`): a link's
  // answer is said only while nothing newer has been.
  const turns = useRef(0);
  // Which collection was last asked for: its servers and filters.
  const lastCollection = useRef("");
  const setSaid = useCallback((line: SetStateAction<{ words: string; problem: boolean } | null>) => {
    turns.current += 1;
    setSaidNow(line);
  }, []);
  const sayLink = useCallback((words: string | null) => setSaidNow((now) => (words !== null ? { words, problem: true, link: true } : now?.link === true ? null : now)), []);
  // Stars the server has taken since this list loaded, drawn over the items
  // without moving them.
  const [stars, setStars] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [starring, setStarring] = useState<ReadonlySet<string>>(new Set());
  // Files on their way to the browser or the share sheet: only the sheet takes long enough to show.
  const [getting, setGetting] = useState<ReadonlySet<string>>(new Set());
  const [active, setActive] = useState(0);

  const grid = useRef<HTMLUListElement | null>(null);
  const asker = useRef(media);
  asker.current = media;
  // The servers as they are now, for a page to read when it asks. Every
  // change on any server (somebody typing, a presence, a link card) hands
  // this pane a new list of the same servers, and a page that depended on
  // it asked the server all over again each time (#1007).
  const current = useRef(servers);
  current.current = servers;
  // A server coming back asks again (`returns`, below), and so does a page
  // refused by one that was down when it was asked and is back by the answer.
  const [returns, setReturns] = useState(0);
  const generation = useRef(0);
  const lastDates = useRef({ from: "", to: "" });

  const several = servers.length > 1;
  const covered = useMemo(() => inScope(scope, servers), [scope, servers]);
  const coveredKey = covered.map((one) => one.server).join("|");
  const one = scope === EVERY_SERVER ? null : (covered[0] ?? null);
  const mixed = several && scope === EVERY_SERVER;
  const names = useMemo(() => new Map(servers.map((place) => [place.server, directory(place)])), [servers]);
  const placeOf = useCallback((server: string) => servers.find((place) => place.server === server), [servers]);

  /** Ask these servers for a page: the first of a new list (`fresh`), or the next after what each has sent. */
  const load = useCallback(
    async (targets: readonly string[], fresh: boolean, held: ReadonlyMap<string, Stream<MediaItem>> | null) => {
      const asked = mediaAsk(filters);
      if (typeof asked === "string") {
        setProblems([{ server: null, words: asked }]);
        setLoading(false);
        return;
      }
      const mine = generation.current;
      const downThen = new Set(current.current.filter((place) => place.online === false).map((place) => place.server));
      setLoading(true);
      const answers = await Promise.all(
        targets.map(async (server) => {
          const before = fresh ? null : (held?.get(server)?.items.at(-1)?.cursor ?? null);
          // A server that can't say what's leaving soon would answer with
          // everything instead, or has nothing that ever leaves (#583).
          if (asked.leaving && !saysLeaving(current.current.find((place) => place.server === server))) return { server, got: [] };
          try {
            return { server, got: await asker.current(server, { ...asked, before, limit: MEDIA_PAGE }) };
          } catch {
            return { server, got: OFFLINE };
          }
        }),
      );
      if (mine !== generation.current) return;
      // A first page refused by a server that was down when it was asked, and
      // is back by the answer, is asked again: the return was seen with
      // nothing refused yet. A later page keeps Show older for that.
      const backSince = (server: string) => {
        const place = current.current.find((one) => one.server === server);
        return downThen.has(server) && place !== undefined && place.online !== false;
      };
      if (fresh && answers.some(({ server, got }) => typeof got === "string" && backSince(server))) {
        setReturns((count) => count + 1);
        return;
      }
      setLoading(false);
      setProblems(answers.flatMap(({ server, got }) => (typeof got === "string" ? [{ server, words: got }] : [])));
      // A fresh list every server refused leaves what was showing.
      if (fresh && answers.every(({ got }) => typeof got === "string")) return;
      setStreams((before) => {
        const next = new Map(fresh ? [] : (before ?? []));
        for (const { server, got } of answers) {
          const had = fresh ? [] : (next.get(server)?.items ?? []);
          if (typeof got === "string") next.set(server, fresh ? { items: [], more: false } : { items: had, more: true });
          // A page is full, or a little over (the links in one message share
          // one), until the end: an empty page is the end (PROTOCOL §6), and
          // so is a short one, which saves asking for it.
          else next.set(server, { items: [...had, ...got], more: got.length >= MEDIA_PAGE });
        }
        return next;
      });
      if (fresh) {
        setStars(new Map());
        setActive(0);
      }
    },
    [filters],
  );

  // With Leaving soon on, which servers can say what's leaving is part of
  // the collection too: one whose settings come in later is asked then (#583).
  const leavingFrom = filters.leaving ? covered.filter((place) => saysLeaving(place)).map((place) => place.server).join("|") : "";
  // So is which of them have boards: a server's pages hold its boards' files.
  const withBoards = covered.filter((place) => place.boards === true).map((place) => place.server).join("|");
  // A server whose page was refused is asked again once its connection comes
  // back; a drop, or a return with nothing refused, asks nothing. A first
  // page refused only after the return is asked again from `load`.
  const up = covered.filter((place) => place.online !== false).map((place) => place.server).join("|");
  const wasUp = useRef<ReadonlySet<string> | null>(null);
  useEffect(() => {
    const now = new Set(up === "" ? [] : up.split("|"));
    const before = wasUp.current;
    wasUp.current = now;
    if (before !== null && problems.some(({ server }) => server !== null && now.has(server) && !before.has(server))) setReturns((count) => count + 1);
  }, [up, problems]);

  // A changed filter or server is a different collection, not a longer one.
  // A date is typed a digit at a time, so a change there waits for a pause.
  // Nothing else about the servers is: who's typing or around changes them
  // all the time, and that asks nothing (#1007).
  useEffect(() => {
    generation.current += 1;
    setProblems([]);
    // A link's line answers a click (#993): it goes with a different
    // collection, and stays through the same one asked for again.
    const collection = `${coveredKey} ${JSON.stringify(filters)}`;
    if (collection !== lastCollection.current) setSaid(null);
    else setSaidNow((now) => (now?.link === true ? now : null));
    lastCollection.current = collection;
    setLoading(true);
    const dated = lastDates.current.from !== filters.from || lastDates.current.to !== filters.to;
    lastDates.current = { from: filters.from, to: filters.to };
    const targets = coveredKey.split("|");
    const timer = window.setTimeout(() => void load(targets, true, null), dated ? TYPING_PAUSE_MS : 0);
    return () => window.clearTimeout(timer);
  }, [coveredKey, leavingFrom, withBoards, returns, filters, load]);

  const merged = useMemo(
    () => (streams === null ? null : merge(covered.map((place) => [place.server, streams.get(place.server) ?? { items: [], more: false }] as const), mediaOrder)),
    [streams, covered],
  );
  const shown = useMemo(
    () =>
      // What somebody you blocked shared isn't shown (PROTOCOL §5).
      (merged?.shown ?? []).filter(({ server, item }) => !(placeOf(server)?.blocked?.has(item.author_id) ?? false)).map(({ server, item }) => {
        const key = keyOf(server, item);
        const starredNow = stars.get(key);
        const current = starredNow === undefined ? item : { ...item, starred_at: starredNow ? (item.starred_at ?? Date.now()) : null };
        return { server, key, item: current, line: tileLine(current, names.get(server) ?? NOBODY, mixed ? (placeOf(server)?.name ?? server) : null) };
      }),
    [merged, stars, names, mixed, placeOf],
  );

  const toggleStar = async (server: string, key: string, item: MediaItem, line: TileLine) => {
    const file = item.attachment;
    if (!file || starring.has(key)) return;
    const want = !line.starred;
    setStarring((held) => new Set(held).add(key));
    setSaid({ words: starLine(want, "asking"), problem: false });
    const mine = generation.current;
    let problem: string | null;
    try {
      problem = await star(server, file.id, want);
    } catch {
      problem = OFFLINE;
    }
    setStarring((held) => {
      const next = new Set(held);
      next.delete(key);
      return next;
    });
    if (mine !== generation.current) return;
    if (problem === null) {
      setStars((held) => new Map(held).set(key, want));
      setSaid({ words: starLine(want, "done"), problem: false });
    } else {
      setSaid({ words: problem, problem: true });
    }
  };

  // On an iPhone the app fetches the file before the share sheet opens
  // (#703), which takes a moment, so the line says so; the browser takes it
  // at once.
  const way = downloadWay();
  const download = async (server: string, key: string, file: Attachment, title: string) => {
    if (getting.has(key)) return;
    setGetting((held) => new Set(held).add(key));
    const asking = way === "sheet" ? gettingLine(title) : null;
    if (asking !== null) setSaid({ words: asking, problem: false });
    const mine = generation.current;
    let failed = false;
    try {
      await onDownload(server, file);
    } catch {
      failed = true;
    }
    setGetting((held) => {
      const next = new Set(held);
      next.delete(key);
      return next;
    });
    if (mine !== generation.current) return;
    if (failed) setSaid({ words: downloadFailedLine(way, title), problem: true });
    // The sheet is the answer: the line goes back to what it said.
    else if (asking !== null) setSaidNow((now) => (now?.words === asking ? null : now));
  };

  const filtered = isFiltered(filters);
  const empty = mediaEmpty(filtered, filters.leaving);
  // "Leaving soon" is offered where a server can say (#583).
  const offerLeaving = covered.some((place) => saysLeaving(place));
  const keeping = filters.leaving ? leavingLine(one ? one.whenFull : undefined) : keepLine(one ? one.expiryDays : undefined, one?.whenFull === true);
  const problemWords = problems.map(({ server, words }) => (server !== null && several ? `${placeOf(server)?.name ?? server}: ${words}` : words)).join(" ");
  const status = problemWords
    ? { words: problemWords, problem: true }
    : loading
      ? { words: "Loading media…", problem: false }
      : (said ?? { words: keeping, problem: false });

  const tiles = () => [...(grid.current?.querySelectorAll<HTMLButtonElement>(".nx-tile-open") ?? [])];
  const onGridKey = (event: KeyboardEvent<HTMLUListElement>) => {
    const all = tiles();
    const at = all.findIndex((tile) => tile === document.activeElement);
    if (at < 0) return;
    // A row is every tile level with the first.
    const top = all[0]?.getBoundingClientRect().top ?? 0;
    const across = Math.max(1, all.filter((tile) => Math.abs(tile.getBoundingClientRect().top - top) < 1).length);
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, ArrowDown: at + across, ArrowUp: at - across, Home: 0, End: all.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    all[Math.max(0, Math.min(to, all.length - 1))]?.focus();
  };

  const setFilter = (change: Partial<MediaFilters>) => setFilters((held) => ({ ...held, ...change }));

  return (
    <div className="nx-media" data-screen="media">
      <div className="nx-media-top">
        <ServerScope
          servers={servers}
          value={scope}
          onChange={(next) => {
            // People are per server: a different one has different people.
            setScope(next);
            setFilter({ author: null });
          }}
        />
        <div className="nx-media-kindrow">
          <div className="nx-media-kinds" role="group" aria-label="Kind">
            {KINDS.map((kind) => (
              <Button key={kind.label} size="sm" variant="quiet" pressed={filters.kind === kind.key} onClick={() => setFilter({ kind: kind.key })}>
                {kind.label}
              </Button>
            ))}
          </div>
          {offerLeaving || filters.leaving ? (
            <Button size="sm" variant="quiet" pressed={filters.leaving} onClick={() => setFilter({ leaving: !filters.leaving })}>
              Leaving soon
            </Button>
          ) : null}
        </div>
        <div className="nx-media-narrow">
          <div className="nx-media-who">
            {one ? (
              <Select label="Shared by" value={filters.author ?? ""} onChange={(value) => setFilter({ author: value === "" ? null : value })} options={personChoices(one)} />
            ) : (
              <p className="nx-media-who-off">Pick one server to choose a person.</p>
            )}
          </div>
          <TextField label="From" type="date" value={filters.from} max={filters.to || undefined} onChange={(from) => setFilter({ from })} />
          <TextField label="Until" type="date" value={filters.to} min={filters.from || undefined} onChange={(to) => setFilter({ to })} />
        </div>
      </div>
      <div className="nx-media-status">
        <p className="nx-media-line" role="status" data-problem={status.problem ? "" : undefined}>
          {status.words}
        </p>
        {/* How full the server is, for whoever is about to share something
            (SRV-7): the figure, and on hover what happens to old files. */}
        {one?.storage && !filtered ? (
          <span className="nx-media-storage" title={storageDetail(one.storage.used, one.storage.limit, one.expiryDays ?? null, one.whenFull === true)}>
            {storageLine(one.storage.used, one.storage.limit)}
          </span>
        ) : null}
        {filtered ? (
          <Button size="sm" variant="quiet" onClick={() => setFilters(NO_FILTERS)}>
            Clear filters
          </Button>
        ) : null}
      </div>
      <div className="nx-media-body">
        {shown.length === 0 ? (
          streams === null || loading || problems.length > 0 ? null : (
            <div className="nx-media-empty">
              <p className="nx-media-empty-title">{empty.title}</p>
              <p className="nx-media-empty-line">{empty.line}</p>
            </div>
          )
        ) : (
          <ul className="nx-media-grid" aria-label="Shared" ref={grid} onKeyDown={onGridKey} data-mixed={mixed ? "yes" : undefined}>
            {shown.map(({ server, key, item, line }, index) => {
              const { link, attachment, room_id: roomId, message_id: messageId } = item;
              return (
                <Tile
                  key={key}
                  line={line}
                  accent={mixed ? (placeOf(server)?.accent ?? null) : undefined}
                  url={(path) => mediaUrl(server, path)}
                  current={index === Math.min(active, shown.length - 1)}
                  starring={starring.has(key)}
                  getting={way === "sheet" && getting.has(key)}
                  onFocus={() => setActive(index)}
                  onOpen={() => {
                    if (line.opens && roomId !== null && messageId !== null) onOpenItem(server, roomId, messageId);
                  }}
                  onStar={() => void toggleStar(server, key, item, line)}
                  onLink={link ? () => followSaying((url) => onOpenLink(server, url), link.url, turns, sayLink) : null}
                  linkHere={link ? (opensHere?.(server, link.url) ?? false) : false}
                  // A picture opens at its message; anything else can be saved from here.
                  onDownload={attachment && renderAs(attachment.mime) !== "image" ? () => void download(server, key, attachment, line.title) : null}
                />
              );
            })}
          </ul>
        )}
        {merged?.more && shown.length > 0 ? (
          <div className="nx-media-more">
            <Button size="md" busy={loading} onClick={() => void load(merged.next, false, streams)}>
              Show older
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/**
 * One thing somebody shared. The whole tile is the way back to its message:
 * its face, its name, who shared it, where and when. Its buttons sit at the
 * end of its name: the star, and the link or the download.
 */
function Tile({
  line,
  accent,
  url,
  current,
  starring,
  getting,
  onFocus,
  onOpen,
  onStar,
  onLink,
  linkHere,
  onDownload,
}: {
  line: TileLine;
  /** The server's color, when tiles from several servers are mixed. */
  accent: string | null | undefined;
  url: (path: string) => string;
  current: boolean;
  starring: boolean;
  /** Its file is being fetched for the share sheet (#703). */
  getting: boolean;
  onFocus: () => void;
  onOpen: () => void;
  onStar: () => void;
  onLink: (() => void) | null;
  /** The link is a message's, which opens in the app (#993), not a page in the browser. */
  linkHere: boolean;
  onDownload: (() => void) | null;
}) {
  const actions = [
    line.starrable ? (
      <IconButton
        key="star"
        icon="star"
        size="sm"
        label={line.starred ? `Take the star off ${line.title}` : `Star ${line.title}`}
        pressed={line.starred}
        disabled={starring}
        skipTab={!current}
        onClick={onStar}
      />
    ) : null,
    onLink ? (
      linkHere ? (
        <IconButton key="link" icon="message" size="sm" label="Open the message it links to" skipTab={!current} onClick={onLink} />
      ) : (
        <IconButton key="link" icon="popout" size="sm" label={`Open ${line.title} in your browser`} skipTab={!current} onClick={onLink} />
      )
    ) : null,
    onDownload ? (
      <IconButton
        key="save"
        icon="download"
        size="sm"
        label={`Download ${line.title}`}
        unavailable={getting ? gettingLine(line.title) : undefined}
        skipTab={!current}
        onClick={onDownload}
      />
    ) : null,
  ].filter((action) => action !== null);
  return (
    <li className="nx-tile" data-actions={actions.length || undefined} data-starred={line.starred ? "yes" : undefined}>
      <button type="button" className="nx-tile-open" aria-label={line.label} title={line.moment} tabIndex={current ? 0 : -1} disabled={!line.opens} onFocus={onFocus} onClick={onOpen}>
        <Face line={line} url={url} />
        <span className="nx-tile-title" aria-hidden="true">
          {line.title}
        </span>
        <span className="nx-tile-meta" aria-hidden="true">
          <span className="nx-tile-who">{line.who ? <Name person={line.who} size="meta" /> : line.whoName}</span>
          <span className="nx-tile-where">
            {line.dm ? (
              <span className="nx-tile-dm">
                <Icon name="message" size="sm" />
              </span>
            ) : null}
            {line.where ?? "archived room"}
          </span>
        </span>
        <span className="nx-tile-meta" aria-hidden="true">
          <span className="nx-tile-date">{line.date}</span>
          {line.size === null ? null : <span className="nx-tile-size">{line.size}</span>}
        </span>
        {accent === undefined ? null : (
          <span className="nx-tile-meta" aria-hidden="true">
            <ServerMark accent={accent} />
            <span className="nx-tile-server">{line.serverName}</span>
          </span>
        )}
      </button>
      {actions.length > 0 ? <span className="nx-tile-actions">{actions}</span> : null}
    </li>
  );
}

/**
 * The tile's face, the same size whatever it holds and before anything
 * loads: a picture whole inside it, a video's poster and length, a link's
 * site, or the kind's glyph.
 */
function Face({ line, url }: { line: TileLine; url: (path: string) => string }) {
  const face = line.face;
  switch (face.kind) {
    case "image":
      return (
        <span className="nx-tile-face" data-face="image" aria-hidden="true">
          <img src={url(face.path)} alt="" width={face.width ?? undefined} height={face.height ?? undefined} loading="lazy" decoding="async" />
        </span>
      );
    case "video":
      return (
        <span className="nx-tile-face" data-face="video" aria-hidden="true">
          {face.poster === null ? <Icon name="play" size="lg" /> : <img src={url(face.poster)} alt="" loading="lazy" decoding="async" />}
          {face.length === null ? null : <span className="nx-tile-length">{face.length}</span>}
        </span>
      );
    case "link":
      return (
        <span className="nx-tile-face" data-face="link" aria-hidden="true">
          {face.icon === null ? <Icon name="link" size="lg" /> : <img className="nx-tile-favicon" src={face.icon} alt="" />}
          <span className="nx-tile-domain">{face.domain}</span>
        </span>
      );
    case "glyph":
      return (
        <span className="nx-tile-face" data-face="glyph" aria-hidden="true">
          <Icon name={GLYPH[face.of]} size="lg" />
          <span className="nx-tile-word">{face.word}</span>
        </span>
      );
  }
}
