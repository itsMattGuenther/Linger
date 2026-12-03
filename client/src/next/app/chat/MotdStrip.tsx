import { memo, useCallback, useMemo, useRef, useState } from "react";
import type { CustomEmoji } from "../../../generated/CustomEmoji";
import type { Motd } from "../../../generated/Motd";
import type { User } from "../../../generated/User";
import { nameless } from "../../../lib/gone";
import { setWhen } from "../../../lib/time";
import { followSaying } from "../../core/messageLinks";
import { Icon, IconButton, Name } from "../../kit";
import { type CustomEmojiByName, type MentionLookup, MessageText } from "./MessageText";
import "./MotdStrip.css";

const NO_EMOJI: readonly CustomEmoji[] = [];

/**
 * A room's message of the day (SPEC §4.1, #464), whole, under the room's
 * header: what's happening now, where the topic in the header says what the
 * room is about. Its words read as a message's do, links and all, with who set
 * it and when under them.
 *
 * The arrow folds it to one line that stays put, for you on this device; a
 * new message of the day opens it again (core/chat/motd.ts). Nothing about it
 * is a count or a call: it's there for whoever comes in.
 */
export const MotdStrip = memo(function MotdStrip({
  motd,
  people,
  gone,
  me,
  customEmoji = NO_EMOJI,
  now,
  folded,
  onFold,
  onOpenLink,
}: {
  motd: Motd;
  /** Everyone the room may name, by id: who set it, and anybody it mentions. */
  people: ReadonlyMap<string, User>;
  /** Deleted accounts (#650): one that set it is named so. */
  gone?: ReadonlySet<string>;
  me: User | null;
  customEmoji?: readonly CustomEmoji[];
  now: number;
  folded: boolean;
  onFold: (folded: boolean) => void;
  /**
   * Open a link: in the browser, or a message's link in the app (#993). One
   * that can't be opened rejects with a sentence, shown under the words.
   */
  onOpenLink: (href: string) => void | Promise<void>;
}) {
  const byHandle = useMemo(() => new Map([...people.values()].map((person) => [person.username, person])), [people]);
  const mentions = useCallback<MentionLookup>(
    (handle) => {
      const person = byHandle.get(handle);
      return person === undefined ? null : { name: person.display_name, me: person.id === me?.id };
    },
    [byHandle, me?.id],
  );
  const emoji = useMemo<CustomEmojiByName>(() => new Map(customEmoji.map((one) => [one.name, one])), [customEmoji]);
  // A message's link in it that can't be opened says why here, as on a
  // message (#993). The strip is drawn again for another room or another
  // message of the day (`ChatView`), so what's said is this one's alone.
  const [problem, setProblem] = useState<string | null>(null);
  const turns = useRef(0);
  // A link clicked on the folded line that can't be opened unfolds the strip
  // to say why, rather than saying nothing.
  const foldedNow = useRef(folded);
  foldedNow.current = folded;
  const onFoldNow = useRef(onFold);
  onFoldNow.current = onFold;
  const say = useCallback((words: string | null) => {
    setProblem(words);
    if (words !== null && foldedNow.current) onFoldNow.current(false);
  }, []);
  const openLink = useCallback((href: string) => followSaying(onOpenLink, href, turns, say), [onOpenLink, say]);
  // Folded to one line, it has no line under it: folding clears what was
  // said, and an answer to a click from before the fold says nothing.
  const fold = () => {
    if (!folded) {
      turns.current += 1;
      setProblem(null);
    }
    onFold(!folded);
  };
  const by = people.get(motd.set_by);
  // Nothing, for a time that can't be drawn (#509).
  const when = setWhen(motd.set_at, now);

  return (
    <div className="nx-motd" role="note" aria-label="Message of the day" data-folded={folded ? "yes" : undefined}>
      <Icon name="pin" size="sm" />
      <div className="nx-motd-words">
        <MessageText source={motd.text} mentions={mentions} emoji={emoji} onOpenLink={openLink} writtenAt={motd.set_at} />
        {problem !== null && !folded ? (
          <p className="nx-motd-problem" role="alert">
            {problem}
          </p>
        ) : null}
        {folded ? null : (
          <p className="nx-motd-by">
            Message of the day, set by {by ? <Name person={by} size="inline" /> : nameless(motd.set_by, gone)}
            {when === "" ? null : ` ${when}`}
          </p>
        )}
      </div>
      <IconButton
        icon={folded ? "down" : "up"}
        label={folded ? "Show the whole message of the day" : "Fold the message of the day to one line"}
        size="sm"
        onClick={fold}
      />
    </div>
  );
});
