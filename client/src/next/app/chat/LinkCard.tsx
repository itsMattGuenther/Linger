import { memo, useState } from "react";
import type { LinkPreview } from "../../../generated/LinkPreview";
import type { LinkedCardWords } from "../../core/chat/linkedCard";
import { Icon } from "../../kit";
import "./LinkCard.css";

/**
 * A link, as a one-line card: its icon, its title, its domain (SPEC §4.7:
 * "not a 400px billboard"). The card is its final size from the start, with
 * the address's host until the server's preview arrives, so it never makes a
 * row grow after it has been measured.
 */
export const LinkCard = memo(function LinkCard({
  url,
  preview,
  onOpen,
}: {
  url: string;
  preview: LinkPreview | undefined;
  onOpen: (url: string) => void;
}) {
  const domain = preview?.domain ?? hostOf(url);
  const title = preview?.title ?? domain;
  return (
    <button type="button" className="nx-linkcard" title={url} aria-label={`${title}, ${domain}`} onClick={() => onOpen(url)}>
      <span className="nx-linkcard-icon" aria-hidden="true">
        {preview?.icon ? <img src={preview.icon} alt="" /> : <Icon name="link" size="md" />}
      </span>
      <span className="nx-linkcard-text">
        <span className="nx-linkcard-title">{title}</span>
        <span className="nx-linkcard-domain">{domain}</span>
      </span>
    </button>
  );
});

/**
 * A message's link on this server, as a card the size of any link's (SPEC
 * §4.7, #993): the message's first line, and who wrote it and where.
 * Clicking it opens the conversation at the message. A post's or a reply's
 * (SPEC §4.21, #991) has the board's mark, or the first picture in it.
 */
export const MessageLinkCard = memo(function MessageLinkCard({
  url,
  words,
  picture,
  onOpen,
}: {
  url: string;
  words: LinkedCardWords;
  /** `words.picture`'s address, to draw. */
  picture?: string;
  onOpen: (url: string) => void;
}) {
  // A picture that won't load (gone since, or not reached) leaves the board's mark.
  const [broken, setBroken] = useState<string | null>(null);
  const shown = picture !== undefined && picture !== broken ? picture : undefined;
  return (
    <button
      type="button"
      className="nx-linkcard"
      data-message-link="yes"
      data-quiet={words.quiet ? "yes" : undefined}
      title={url}
      aria-label={`${words.label}. Go to it.`}
      onClick={() => onOpen(url)}
    >
      <span className="nx-linkcard-icon" data-picture={shown === undefined ? undefined : "yes"} aria-hidden="true">
        {shown !== undefined ? (
          <img src={shown} alt="" decoding="async" onError={() => setBroken(shown)} />
        ) : (
          <Icon name={words.board ? "book" : "message"} size="md" />
        )}
      </span>
      <span className="nx-linkcard-text">
        <span className="nx-linkcard-title">{words.title}</span>
        <span className="nx-linkcard-where">{words.where}</span>
      </span>
    </button>
  );
});

export function hostOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return url;
  }
}
