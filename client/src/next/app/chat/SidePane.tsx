import { type Dispatch, memo, type SetStateAction, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MessageId } from "../../../generated/MessageId";
import type { RoomId } from "../../../generated/RoomId";
import type { AuthedApi } from "../../../lib/api";
import { leaveDraft, takeHandoff } from "../../core/handoff";
import { tabCommand } from "../../core/keys";
import { onPhone } from "../../core/phone";
import { type Reporter, startReporting, windowTarget } from "../../core/report";
import type { Intent, VoiceControlQuestion } from "../../core/share";
import { closeTab, isPreview, isTool, keepTab, keyOf, moveTab, openTab, previewTab, pushTab, same, selectTab, type SideTab, stepTab, type TabKey, type Tabs } from "../../core/tabs";
import { IconButton, type TabItem } from "../../kit";
import { MediaPanel, type OpenFound, SearchPanel } from "../tools/panels";
import { ChatView } from "./ChatView";
import type { InVoice } from "./VoiceStrip";
import { draftStore, useConversationPane } from "./useConversationPane";

/** A conversation to show, and the message to go to in it, if one was named. */
export interface SideOpen {
  tab: TabKey;
  message?: MessageId | null;
  /** A person opened from the list (#351): the next one takes this tab over until it's kept. */
  preview?: boolean;
  /** A share in its voice to watch there, by session: Watch pressed in the voice bar (#746). */
  watch?: string | null;
}

/** What the list window may ask of the side while it's out. */
export interface SideHandle {
  open: (opening: SideOpen) => void;
  draftOf: (conversation: string) => string;
  /** On a board, the post open in a tab, which goes along with it (SPEC §4.21). */
  postOf: (tab: string) => MessageId | null;
  /**
   * The phone's Back, inside the showing screen first: a post, or New post,
   * goes back to its board's posts (#992). Answers whether it went
   * anywhere; when it didn't, the screen itself comes off.
   */
  back: () => boolean;
}

export interface SidePaneProps {
  /** The list window's own sign-ins: the side is in the owner, and borrows nothing. */
  apis: ReadonlyMap<string, AuthedApi>;
  /** What only the owner may do, asked of it directly (`Sharing.local`). */
  intend: (intent: Intent) => Promise<void>;
  /** The open tabs, conversations and Media or Search, kept by the list window so they outlast folding. */
  tabs: Tabs<SideTab>;
  setTabs: Dispatch<SetStateAction<Tabs<SideTab>>>;
  /** The conversation the side unfolded on, if it unfolded to show one. */
  first: SideOpen | null;
  /**
   * How the list window reaches the side while it's out: to show a
   * conversation, and to read a box's draft before its tab moves to a window
   * of its own. Called with the side's own; hand back a way to let it go.
   */
  bind: (side: SideHandle) => () => void;
  /** Show a conversation, as the list would: here, or in its own window, at a message if one is named. */
  show: (server: string, roomId: RoomId, messageId?: MessageId) => void;
  /** Changes when Search's box should get the cursor again (Ctrl+K). */
  searchAsk: number;
  /** Media's or Search's tab into a window of its own. */
  onPopOutTool: (which: "media" | "search") => void;
  /** Mute, Deafen and Leave on a voice line: the list window acts itself, as its voice bar does. */
  voiceControl: (press: VoiceControlQuestion) => void;
  /**
   * Fold back to just the list: the button at the conversations' own left
   * edge, which folding takes away, so a second click can't land on
   * whatever the list has there (its close button).
   */
  onFold: () => void;
  /** Linger's own close button for the list window, where the desktop draws none. */
  onClose?: () => void;
  /**
   * The phone (SPEC §4.15): one screen over another instead of tabs, and
   * this takes the top one off, as the phone's own Back does.
   */
  onBack?: () => void;
  /** On the phone, the voice you're in, for every screen but its room's (#429). */
  inVoice?: InVoice;
}

/**
 * Conversations beside the list (#337, docs/design/buddy-list.md,
 * "Conversations beside the list"): tabs, and the showing conversation, in
 * the list window itself. Drawn only while the list window is unfolded, so
 * it counts towards where you are, and holds back the chime for what you're
 * looking at, only while it's there to be seen.
 */
export const SidePane = memo(function SidePane({ apis, intend, tabs, setTabs, first, bind, show, searchAsk, onPopOutTool, voiceControl, onFold, onClose, onBack, inVoice }: SidePaneProps) {
  const tabsNow = useRef(tabs);
  tabsNow.current = tabs;
  const findTab = useCallback((id: string): SideTab | undefined => tabsNow.current.open.find((tab) => keyOf(tab) === id), []);
  // A conversation's tab, for uploads that finish after their tab was left.
  const find = useCallback((id: string): TabKey | undefined => {
    const tab = findTab(id);
    return tab && !isTool(tab) ? tab : undefined;
  }, [findTab]);
  // A draft that came with the first conversation, back from a window of
  // its own, and on a board the post that was open there (core/handoff.ts).
  const [handed] = useState(() => {
    const store = draftStore();
    return store && first ? takeHandoff(store, keyOf(first.tab), Date.now()) : null;
  });
  const firstSeed = first && handed ? { conversation: keyOf(first.tab), text: handed.text, post: handed.post } : null;
  const firstPost = first && handed?.post ? { tab: first.tab, post: handed.post } : null;
  const [firstMessage] = useState(() => (first?.message ? { tab: first.tab, id: first.message } : null));
  const [firstWatch] = useState(() => (first?.watch ? { tab: first.tab, session: first.watch } : null));
  const active = tabs.active;
  const conversation = active && !isTool(active) ? active : null;
  const tool = active && isTool(active) ? active.tool : null;
  // Typing in a person's preview tab keeps it (#351).
  const onTyped = useCallback(
    (id: string) => {
      if (!isPreview(tabsNow.current, id)) return;
      setTabs((held) => {
        const tab = held.open.find((open) => keyOf(open) === id);
        return tab ? keepTab(held, tab) : held;
      });
    },
    [setTabs],
  );
  // The servers with a tab here: only their changes draw the side (#533).
  const tabServers = tabs.open.flatMap((tab) => (isTool(tab) ? [] : [tab.server])).join(" ");
  const among = useMemo(() => (tabServers === "" ? [] : [...new Set(tabServers.split(" "))]), [tabServers]);
  const view = useConversationPane({ apis, intend, active: conversation, find, show, firstSeed, firstPost, firstMessage, firstWatch, voiceControl, onTyped, among });
  const { goToMessage, watchShare, askFocus, seedDraft, showPost, forgetTab, draftOf, postOf, tabItem, postShown, backIn } = view;

  // A board's tab that closes, or moves to a window of its own, forgets the
  // post it had open: opened again here, it's the board's list (SPEC §4.21).
  // Any tab that goes lets go of a jump's "Couldn't load that message." in
  // it, never seen or not (#1006).
  const tabIds = tabs.open.map((tab) => keyOf(tab)).join("\n");
  const openNow = useRef(tabs.open);
  openNow.current = tabs.open;
  const heldTabs = useRef<readonly SideTab[]>([]);
  useEffect(() => {
    const now = tabIds === "" ? [] : tabIds.split("\n");
    for (const tab of heldTabs.current) if (!isTool(tab) && !now.includes(keyOf(tab))) forgetTab(tab);
    heldTabs.current = openNow.current;
  }, [tabIds, forgetTab]);

  // A conversation opened while the side is out: to the message before its
  // tab, so the room opens once, around it (#266), then the cursor.
  const opened = useCallback(
    ({ tab, message, preview, watch }: SideOpen) => {
      // Back from a window of its own, perhaps with a draft, and on a board
      // the post that was open there: it opens where you left off in it.
      // Before the message, so a message asked for with it lands over it (#992 review).
      const store = draftStore();
      const handed = store ? takeHandoff(store, keyOf(tab), Date.now()) : null;
      if (handed?.post) showPost(tab, handed.post);
      if (message) goToMessage(tab, message);
      if (watch) watchShare(tab, watch);
      setTabs((held) => (onPhone() ? pushTab(held, tab) : preview ? previewTab(held, tab) : openTab(held, tab)));
      askFocus();
      // Only with words: an empty one would let go of another tab's still waiting.
      if (handed && handed.text.trim() !== "") seedDraft({ conversation: keyOf(tab), text: handed.text, post: handed.post });
    },
    [goToMessage, watchShare, setTabs, askFocus, seedDraft, showPost],
  );
  const back = useCallback(() => {
    const showing = tabsNow.current.active;
    return showing !== null && !isTool(showing) && backIn(keyOf(showing));
  }, [backIn]);
  useEffect(() => bind({ open: opened, draftOf, postOf, back }), [bind, opened, draftOf, postOf, back]);

  // Presence: the list window's focus, the person moving in it, and the
  // conversation on show here, reported as the side (core/report.ts). Folded
  // away, it shows nothing, and says so.
  const reporter = useRef<Reporter | null>(null);
  useEffect(() => {
    const reporting = startReporting(intend, windowTarget());
    reporter.current = reporting;
    return () => {
      reporting.stop();
      if (reporter.current === reporting) reporter.current = null;
    };
  }, [intend]);
  // Media or Search shows no conversation: you're around, not in a room.
  const anyServer = apis.keys().next().value;
  useEffect(() => {
    if (conversation) reporter.current?.showing(conversation.server, conversation.roomId, postShown);
    else if (tool !== null && anyServer !== undefined) reporter.current?.showing(anyServer, null);
  }, [conversation, tool, anyServer, postShown]);

  // A tab into a window of its own: the owner opens windows, and the draft
  // goes along (core/handoff.ts).
  const popOut = useCallback(
    (id: string) => {
      const tab = findTab(id);
      if (!tab) return;
      if (isTool(tab)) onPopOutTool(tab.tool);
      else {
        const store = draftStore();
        // On a board, the post open in it goes too, with its draft. New post
        // doesn't: its title and first message stay here, under New post.
        if (store) leaveDraft(store, id, draftOf(id), Date.now(), postOf(id));
        void intend({ kind: "popout", server: tab.server, roomId: tab.roomId }).catch(() => undefined);
      }
      setTabs((held) => closeTab(held, tab));
    },
    [findTab, intend, draftOf, postOf, setTabs, onPopOutTool],
  );
  // A search hit or a media tile: its conversation, at the message, where conversations open.
  const onFound = useCallback<OpenFound>((server, roomId, messageId) => show(server, roomId, messageId), [show]);

  // Tab shortcuts (core/keys.ts), taken before the focused control sees
  // them, so they work from the message box too. Ctrl+, and Ctrl+K are the
  // list's, beside it or not.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const command = tabCommand(event);
      if (command === null) return;
      event.preventDefault();
      setTabs((held) => {
        if (command.kind === "step") return stepTab(held, command.by);
        if (command.kind === "move") {
          const at = held.open.findIndex((tab) => same(tab, held.active));
          return held.active && at >= 0 ? moveTab(held, held.active, at + command.by) : held;
        }
        if (command.kind === "close") return held.active ? closeTab(held, held.active) : held;
        const tab = command.to === "last" ? held.open.at(-1) : held.open[command.to];
        return tab ? selectTab(held, tab) : held;
      });
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [setTabs]);

  const items = useMemo(
    () =>
      tabs.open.flatMap((tab): TabItem[] => {
        if (isTool(tab)) {
          const name = tab.tool === "media" ? "Media" : "Search";
          return [{ id: keyOf(tab), title: name, label: name, lead: { kind: "icon", icon: tab.tool }, closable: true }];
        }
        const item = tabItem(tab, same(tab, tabs.active));
        if (!item) return [];
        return [isPreview(tabs, keyOf(tab)) ? { ...item, preview: true, label: `${item.label}, preview` } : item];
      }),
    [tabs, tabItem],
  );

  // Inside a post, or New post, on the phone: Back goes to the board's
  // posts, which an iPhone's swipe back can't show under it, so the list
  // isn't drawn there either (ListWindow.css, #992).
  const inside = view.pane?.board !== undefined && view.pane.board.view !== "list";
  return (
    <div className="nx-side" data-screen="side" data-inside={onPhone() && inside ? "post" : undefined}>
      <ChatView
        tabs={items}
        activeId={active ? keyOf(active) : null}
        onSelectTab={(id) => {
          const tab = findTab(id);
          if (tab) setTabs((held) => selectTab(held, tab));
        }}
        onCloseTab={(id) => {
          const tab = findTab(id);
          if (tab) setTabs((held) => closeTab(held, tab));
        }}
        onMoveTab={(id, to) => {
          const tab = findTab(id);
          if (tab) setTabs((held) => moveTab(held, tab, to));
        }}
        // A phone has one window: nothing pops out of it (SPEC §4.15).
        onPopOut={onPhone() ? undefined : popOut}
        leading={<IconButton icon="fold" label="Fold back to your list" onClick={onFold} />}
        stack={onBack ? { onBack } : undefined}
        inVoice={inVoice}
        onCloseWindow={onClose}
        pane={view.pane}
        others={tabs.open.filter(isTool).map((open) =>
          open.tool === "media"
            ? { id: keyOf(open), label: "Media", body: <MediaPanel apis={apis} onOpen={onFound} /> }
            : { id: keyOf(open), label: "Search", body: <SearchPanel apis={apis} onOpen={onFound} focusRequest={searchAsk} /> },
        )}
      />
      {view.card}
    </div>
  );
});
