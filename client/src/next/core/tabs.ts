/**
 * The tabs beside the list (docs/design/buddy-list.md, "Conversations beside
 * the list"): which are open, in what order, and which one is showing. Pure,
 * so every move is tested without a window.
 *
 * A tab is a conversation on a server, or Media or Search (#337). Opening one
 * that is already open shows it rather than adding a second. Closing the
 * showing tab shows its right-hand neighbor, or the left one at the end, the
 * way browsers do.
 */
import type { MessageId } from "../../generated/MessageId";
import type { RoomId } from "../../generated/RoomId";

/** A conversation's tab: a room, a board or a DM on a server. */
export interface TabKey {
  server: string;
  roomId: RoomId;
}

/**
 * Where something is said in a tab: its conversation, and on a board the
 * post open in it, or `"new"` for the post being started (SPEC §4.21). A
 * board's tab is the board; which post shows in it is the tab's own, and
 * isn't kept between runs.
 */
export interface TalkKey extends TabKey {
  post?: MessageId | "new";
}

/**
 * A stable string for where something is said: the tab's own, or on a
 * board, the tab's with the post after it. A box's drafts and unsent
 * messages are kept by it, so each post has its own.
 */
export function talkIdOf(tab: TabKey, post: MessageId | "new" | null): string {
  return post === null ? keyOf(tab) : `${keyOf(tab)}>${post}`;
}

/**
 * Back from `talkIdOf`'s string, with `find` turning the tab's part into
 * its tab. A post's part is a message id or "new", and neither a server's
 * address nor a room's id has a `>` in it.
 */
export function talkOf(id: string, find: (tab: string) => TabKey | undefined): TalkKey | undefined {
  const at = id.lastIndexOf(">");
  if (at < 0) return find(id);
  const tab = find(id.slice(0, at));
  return tab ? { ...tab, post: id.slice(at + 1) } : undefined;
}

/** The tab a `talkIdOf` string talks in: a board's tab for a post in it, the id itself for anything else. */
export function tabOfTalk(id: string): string {
  const at = id.lastIndexOf(">");
  return at < 0 ? id : id.slice(0, at);
}

/** Media or Search, as a tab beside the list (#337): one of each, across every server. */
export interface ToolTab {
  tool: "media" | "search";
}

/** Anything the tabs beside the list can hold. */
export type SideTab = TabKey | ToolTab;

export function isTool(tab: SideTab): tab is ToolTab {
  return "tool" in tab;
}

export interface Tabs<T extends SideTab = TabKey> {
  open: T[];
  /** Always one of `open`, or null when none is. */
  active: T | null;
  /**
   * The tab a person was opened in from the list, until it's kept (#351):
   * the next person opened takes its place, so looking around doesn't pile
   * up tabs. Typing in it, or opening it another way, keeps it. One of
   * `open`, or null or absent when there's none. Never stored.
   */
  preview?: T | null;
}

export const NO_TABS: Tabs<never> = { open: [], active: null };

export function same(a: SideTab | null, b: SideTab | null): boolean {
  if (a === null || b === null) return false;
  if (isTool(a) || isTool(b)) return isTool(a) && isTool(b) && a.tool === b.tool;
  return a.server === b.server && a.roomId === b.roomId;
}

/** A stable string for a tab, for React keys and storage. */
export function keyOf(tab: SideTab): string {
  return isTool(tab) ? `tool:${tab.tool}` : `${tab.server}#${tab.roomId}`;
}

/** Show a tab: its own if open, a new one at the end if not. Opening the preview this way keeps it. */
export function openTab<T extends SideTab>(tabs: Tabs<T>, tab: T): Tabs<T> {
  const kept = keepTab(tabs, tab);
  const existing = kept.open.find((held) => same(held, tab));
  if (existing) return { ...kept, active: existing };
  return { ...kept, open: [...kept.open, tab], active: tab };
}

/**
 * Show a tab as a preview (#351): a person opened from the list. It takes the
 * place of the preview already open, where that one was, and becomes the
 * preview itself. A tab that's open already just shows, as it was.
 */
export function previewTab<T extends SideTab>(tabs: Tabs<T>, tab: T): Tabs<T> {
  const existing = tabs.open.find((held) => same(held, tab));
  if (existing) return { ...tabs, active: existing };
  const at = tabs.preview ? tabs.open.findIndex((held) => same(held, tabs.preview ?? null)) : -1;
  if (at === -1) return { open: [...tabs.open, tab], active: tab, preview: tab };
  const open = [...tabs.open];
  open[at] = tab;
  return { open, active: tab, preview: tab };
}

/** Keep the preview tab (#351): it was typed in, or opened another way. Any other tab is already kept. */
export function keepTab<T extends SideTab>(tabs: Tabs<T>, tab: T): Tabs<T> {
  return tabs.preview && same(tabs.preview, tab) ? tabsOf(tabs.open, tabs.active, null) : tabs;
}

/** Tabs, with a preview only when there is one, so tabs without one stay as they always were. */
function tabsOf<T extends SideTab>(open: T[], active: T | null, preview: T | null | undefined): Tabs<T> {
  return preview ? { open, active, preview } : { open, active };
}

/** The preview tab, if it is the one with this key (`keyOf`). */
export function isPreview(tabs: Tabs<SideTab>, key: string): boolean {
  return tabs.preview ? keyOf(tabs.preview) === key : false;
}

export function selectTab<T extends SideTab>(tabs: Tabs<T>, tab: T): Tabs<T> {
  const existing = tabs.open.find((held) => same(held, tab));
  return existing ? { ...tabs, active: existing } : tabs;
}

export function closeTab<T extends SideTab>(tabs: Tabs<T>, tab: T): Tabs<T> {
  const index = tabs.open.findIndex((held) => same(held, tab));
  if (index === -1) return tabs;
  const open = tabs.open.filter((_, at) => at !== index);
  const preview = same(tabs.preview ?? null, tab) ? null : tabs.preview;
  if (!same(tabs.active, tab)) return tabsOf(open, tabs.active, preview);
  const next = open[index] ?? open[index - 1] ?? null;
  return tabsOf(open, next, preview);
}

/**
 * The phone's way (SPEC §4.15, docs/design/architecture.md, "The phone's one
 * window"): one screen over another, with no tabs to see. What opens goes on
 * top and shows, moved up if it was open lower down, so Back never shows the
 * same thing twice. Nothing is a preview: there's no row for one to save.
 */
export function pushTab<T extends SideTab>(tabs: Tabs<T>, tab: T): Tabs<T> {
  const open = tabs.open.filter((held) => !same(held, tab));
  return tabsOf([...open, tab], tab, null);
}

/** Back on the phone: the showing screen comes off, and the one under it shows. */
export function backTab<T extends SideTab>(tabs: Tabs<T>): Tabs<T> {
  return tabs.active === null ? tabs : closeTab(tabs, tabs.active);
}

/** Move a tab to a new position (dragging along the row), keeping it showing if it was. */
export function moveTab<T extends SideTab>(tabs: Tabs<T>, tab: T, to: number): Tabs<T> {
  const from = tabs.open.findIndex((held) => same(held, tab));
  if (from === -1) return tabs;
  const open = [...tabs.open];
  const [moved] = open.splice(from, 1);
  if (!moved) return tabs;
  open.splice(Math.max(0, Math.min(to, open.length)), 0, moved);
  return tabsOf(open, tabs.active, tabs.preview);
}

/** The tab `step` places along from the showing one, wrapping (Alt+←/→ in the prototype, Ctrl+Tab in the app). */
export function stepTab<T extends SideTab>(tabs: Tabs<T>, step: number): Tabs<T> {
  if (tabs.open.length === 0 || tabs.active === null) return tabs;
  const index = tabs.open.findIndex((held) => same(held, tabs.active));
  const length = tabs.open.length;
  const next = tabs.open[(((index + step) % length) + length) % length];
  return next ? { ...tabs, active: next } : tabs;
}

/** Drop tabs for conversations that no longer exist or that this window can't see. */
export function keepOnly<T extends SideTab>(tabs: Tabs<T>, exists: (tab: T) => boolean): Tabs<T> {
  const open = tabs.open.filter(exists);
  if (open.length === tabs.open.length) return tabs;
  const active = tabs.active !== null && open.some((held) => same(held, tabs.active)) ? tabs.active : (open[0] ?? null);
  const preview = tabs.preview && open.some((held) => same(held, tabs.preview ?? null)) ? tabs.preview : null;
  return tabsOf(open, active, preview);
}

/**
 * Tabs as stored on this computer, so they come back after a restart. Read
 * back defensively: anything malformed is dropped rather than trusted. A
 * preview isn't stored: after a restart every tab is kept.
 */
export function saveTabs(tabs: Tabs<SideTab>): string {
  return JSON.stringify({ v: 1, open: tabs.open, active: tabs.active });
}

export function loadTabs(stored: string | null): Tabs<SideTab> {
  if (stored === null) return NO_TABS;
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    return NO_TABS;
  }
  if (typeof parsed !== "object" || parsed === null || !("v" in parsed) || parsed.v !== 1 || !("open" in parsed) || !Array.isArray(parsed.open)) {
    return NO_TABS;
  }
  const open = parsed.open.flatMap((tab: unknown): SideTab[] => {
    if (isTabKey(tab)) return [{ server: tab.server, roomId: tab.roomId }];
    if (isToolTab(tab)) return [{ tool: tab.tool }];
    return [];
  });
  const wanted = "active" in parsed && (isTabKey(parsed.active) || isToolTab(parsed.active)) ? parsed.active : null;
  const active = open.find((held) => same(held, wanted)) ?? open[0] ?? null;
  return { open, active };
}

function isTabKey(value: unknown): value is TabKey {
  return (
    typeof value === "object" &&
    value !== null &&
    "server" in value &&
    "roomId" in value &&
    typeof value.server === "string" &&
    typeof value.roomId === "string" &&
    value.server.length > 0 &&
    value.roomId.length > 0
  );
}

function isToolTab(value: unknown): value is ToolTab {
  return typeof value === "object" && value !== null && "tool" in value && (value.tool === "media" || value.tool === "search");
}
