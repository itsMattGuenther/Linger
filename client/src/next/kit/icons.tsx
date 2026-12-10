/**
 * The icon set: every glyph the new client draws, from the approved prototype
 * (`client/prototypes/buddy-list/app.js` on the `design/buddy-list` branch), on a 16×16 grid in `currentColor`.
 *
 * Generated once from the prototype and then owned here. Add a glyph by drawing
 * it on the same grid with the same stroke weights (1.3–1.6), then list it in
 * the gallery (`tests/fixtures/kit.tsx`).
 */
import type { ReactElement } from "react";

export const ICON_NAMES = [
  "close",
  "minimize",
  "caret",
  "knock",
  "message",
  "card",
  "speaker",
  "speakerOff",
  "note",
  "book",
  "pencil",
  "moon",
  "sun",
  "door",
  "media",
  "search",
  "send",
  "back",
  "block",
  "flag",
  "copy",
  "mic",
  "micOff",
  "link",
  "audio",
  "file",
  "star",
  "quiet",
  "popout",
  "popin",
  "fold",
  "unfold",
  "beside",
  "plus",
  "more",
  "up",
  "down",
  "left",
  "right",
  "check",
  "gear",
  "tag",
  "windows",
  "bell",
  "key",
  "stack",
  "hash",
  "people",
  "house",
  "play",
  "pause",
  "record",
  "stop",
  "compose",
  "head",
  "headOff",
  "leave",
  "go",
  "intoTabs",
  "smile",
  "react",
  "download",
  "pin",
  "screen",
  "share",
  "fullscreen",
  "windowed",
  "preview",
  "details",
] as const;

export type IconName = (typeof ICON_NAMES)[number];

export const ICON_PATHS: Record<IconName, ReactElement> = {
  // A screen being shared (#360): a monitor on its stand. The mark beside a
  // person or room sharing, and Watch.
  screen: (
    <>
      <rect x="1.8" y="2.5" width="12.4" height="8.6" rx="1.3" fill="none" stroke="currentColor" strokeWidth="1.4" /><path d="M5.5 13.6h5M8 11.1v2.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </>
  ),
  // Share your screen (#360): the same monitor, an arrow going up out of it.
  share: (
    <>
      <rect x="1.8" y="2.5" width="12.4" height="8.6" rx="1.3" fill="none" stroke="currentColor" strokeWidth="1.4" /><path d="M5.5 13.6h5M8 11.1v2.5M8 8.8V5.2M6.3 6.8L8 5.1l1.7 1.7" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  // Full screen and back (#360): four corners going out, and coming in.
  fullscreen: (
    <>
      <path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  // A share's details line, shown or hidden (#1028): three bars of a meter.
  details: (
    <>
      <path d="M3.5 13V8.5M8 13V3M12.5 13V6" stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" />
    </>
  ),
  // Your share's preview, shown or hidden (#360): an eye.
  preview: (
    <>
      <path d="M1.6 8s2.3-4.3 6.4-4.3S14.4 8 14.4 8s-2.3 4.3-6.4 4.3S1.6 8 1.6 8z" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinejoin="round" /><circle cx="8" cy="8" r="1.9" stroke="currentColor" strokeWidth="1.4" fill="none" />
    </>
  ),
  windowed: (
    <>
      <path d="M6 2.5V6H2.5M10 2.5V6h3.5M10 13.5V10h3.5M6 13.5V10H2.5" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  close: (
    <>
      <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </>
  ),
  // A window's minimize (#386): one stroke as wide as close's cross, through
  // the middle, as Windows draws its own.
  minimize: (
    <>
      <path d="M4 8h8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </>
  ),
  caret: (
    <>
      <path d="M4 6l4 4 4-4" stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  knock: (
    <>
      <rect x="2.5" y="2" width="7" height="12" rx="1" fill="none" stroke="currentColor" strokeWidth="1.4" /><circle cx="7.5" cy="8.4" r=".9" fill="currentColor" /><path d="M11.6 5.6c.8.7 1.2 1.5 1.2 2.4s-.4 1.7-1.2 2.4M13.4 4.2c1.2 1.1 1.8 2.4 1.8 3.8s-.6 2.7-1.8 3.8" stroke="currentColor" strokeWidth="1.3" fill="none" strokeLinecap="round" />
    </>
  ),
  // Someone's card (#351): opened from a person's row, now a click opens them beside the list.
  card: (
    <>
      <rect x="2" y="3.2" width="12" height="9.6" rx="1.6" fill="none" stroke="currentColor" strokeWidth="1.35" /><circle cx="5.7" cy="6.9" r="1.4" fill="none" stroke="currentColor" strokeWidth="1.3" /><path d="M3.9 10.6c.3-1 1-1.5 1.8-1.5s1.5.5 1.8 1.5M9.2 6.6h3M9.2 9h2.2" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </>
  ),
  message: (
    <>
      <path d="M2.5 4.2c0-1 .8-1.7 1.7-1.7h7.6c1 0 1.7.8 1.7 1.7v5.1c0 1-.8 1.7-1.7 1.7H7.2L4.4 13.3v-2.3h-.2c-1 0-1.7-.8-1.7-1.7z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
    </>
  ),
  speaker: (
    <>
      <path d="M2.5 6h2.4L8.4 3v10L4.9 10H2.5z" fill="currentColor" /><path d="M10.6 5.6c.8.7 1.2 1.5 1.2 2.4s-.4 1.7-1.2 2.4M12.4 4c1.2 1.1 1.8 2.5 1.8 4s-.6 2.9-1.8 4" stroke="currentColor" strokeWidth="1.3" fill="none" strokeLinecap="round" />
    </>
  ),
  /* Speaker's off state (#247), drawn as micOff and headOff are: dimmed, struck through. */
  speakerOff: (
    <>
      <path d="M2.5 6h2.4L8.4 3v10L4.9 10H2.5z" fill="currentColor" opacity=".55" /><path d="M10.6 5.6c.8.7 1.2 1.5 1.2 2.4s-.4 1.7-1.2 2.4M12.4 4c1.2 1.1 1.8 2.5 1.8 4s-.6 2.9-1.8 4" stroke="currentColor" strokeWidth="1.3" fill="none" strokeLinecap="round" opacity=".55" /><path d="M2.5 2.5l11 11" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </>
  ),
  note: (
    <>
      <path d="M6 11.5V3.5l7-1.5v8" stroke="currentColor" strokeWidth="1.4" fill="none" /><circle cx="4.4" cy="11.6" r="1.8" fill="currentColor" /><circle cx="11.4" cy="10.1" r="1.8" fill="currentColor" />
    </>
  ),
  book: (
    <>
      <path d="M8 4.3C6.6 3.2 4.8 2.8 2.5 3v9.2c2.3-.2 4.1.2 5.5 1.3 1.4-1.1 3.2-1.5 5.5-1.3V3c-2.3-.2-4.1.2-5.5 1.3zM8 4.3v9.2" stroke="currentColor" strokeWidth="1.3" fill="none" strokeLinejoin="round" />
    </>
  ),
  pencil: (
    <>
      <path d="M10.8 2.7l2.5 2.5-7.6 7.6-3.1.6.6-3.1z" stroke="currentColor" strokeWidth="1.3" fill="none" strokeLinejoin="round" />
    </>
  ),
  moon: (
    <>
      <path d="M12.8 10.2A5.5 5.5 0 0 1 5.8 3.2a5.5 5.5 0 1 0 7 7z" fill="currentColor" />
    </>
  ),
  sun: (
    <>
      <circle cx="8" cy="8" r="3" fill="currentColor" /><path d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M3.4 12.6l1.1-1.1M11.5 4.5l1.1-1.1" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </>
  ),
  door: (
    <>
      <path d="M3 14V2.8c0-.4.3-.8.8-.8H10c.4 0 .8.3.8.8V14" stroke="currentColor" strokeWidth="1.4" fill="none" /><path d="M3 2.4l5 1.4V15L3 14" fill="currentColor" opacity=".35" /><circle cx="6.6" cy="8.6" r=".8" fill="currentColor" /><path d="M1.5 14h13" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </>
  ),
  media: (
    <>
      <rect x="2" y="3" width="12" height="10" rx="1.6" fill="none" stroke="currentColor" strokeWidth="1.4" /><circle cx="5.8" cy="6.6" r="1.2" fill="currentColor" /><path d="M2.5 11.5l3.5-3 2.6 2.2 2-1.6 3 2.4" stroke="currentColor" strokeWidth="1.3" fill="none" strokeLinejoin="round" />
    </>
  ),
  search: (
    <>
      <circle cx="7" cy="7" r="4.3" fill="none" stroke="currentColor" strokeWidth="1.5" /><path d="M10.3 10.3l3.4 3.4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </>
  ),
  send: (
    <>
      <path d="M2.5 8h9M8 4l4 4-4 4" stroke="currentColor" strokeWidth="1.8" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  // Back, on a phone (SPEC §4.15): send's arrow, turned to point the way you
  // came, and centered in its box.
  back: (
    <>
      <path d="M12.5 8H3.5M7.5 4L3.5 8l4 4" stroke="currentColor" strokeWidth="1.8" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  // Somebody you blocked (T-1605): a ring with a stroke across it.
  block: (
    <>
      <circle cx="8" cy="8" r="5.4" stroke="currentColor" strokeWidth="1.4" fill="none" />
      <path d="M4.2 11.8L11.8 4.2" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round" />
    </>
  ),
  // Report to the host (T-1605): a flag on its pole.
  flag: (
    <>
      <path d="M4 14V2.5" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" />
      <path d="M4 3h8l-1.8 2.9L12 8.8H4" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinejoin="round" />
    </>
  ),
  // Copy a message's words (the phone, where holding a message can't select them).
  copy: (
    <>
      <rect x="5.5" y="5.5" width="8" height="8.5" rx="1.4" stroke="currentColor" strokeWidth="1.4" fill="none" />
      <path d="M10.5 3.4V3a1.2 1.2 0 0 0-1.2-1.2H3.4A1.2 1.2 0 0 0 2.2 3v6.2a1.2 1.2 0 0 0 1.2 1.2h.4" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round" />
    </>
  ),
  mic: (
    <>
      <rect x="5.6" y="1.8" width="4.8" height="8" rx="2.4" fill="currentColor" /><path d="M3.5 7.6a4.5 4.5 0 0 0 9 0M8 12.1v2" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round" />
    </>
  ),
  micOff: (
    <>
      <rect x="5.6" y="1.8" width="4.8" height="8" rx="2.4" fill="currentColor" opacity=".5" /><path d="M3.5 7.6a4.5 4.5 0 0 0 9 0M8 12.1v2M2.5 2.5l11 11" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round" />
    </>
  ),
  link: (
    <>
      <path d="M6.8 9.2a2.6 2.6 0 0 0 3.7 0l2.2-2.2a2.6 2.6 0 0 0-3.7-3.7l-.9.9M9.2 6.8a2.6 2.6 0 0 0-3.7 0L3.3 9a2.6 2.6 0 0 0 3.7 3.7l.9-.9" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round" />
    </>
  ),
  audio: (
    <>
      <path d="M2 8h1.6M4.8 5v6M7.4 3v10M10 5.5v5M12.6 7v2M14.2 8H14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </>
  ),
  file: (
    <>
      <path d="M4 1.8h5l3.2 3.2v9.2H4z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" /><path d="M9 1.8V5h3.2" fill="none" stroke="currentColor" strokeWidth="1.4" />
    </>
  ),
  pin: (
    <>
      <path d="M6 1.9h4l-.6 4.3 2.4 2.2v1.2H4.2V8.4l2.4-2.2z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      <path d="M8 9.6v4.6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </>
  ),
  star: (
    <>
      <path d="M8 1.8l1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.6l-3.8 2 .7-4.3-3.1-3 4.3-.6z" fill="currentColor" />
    </>
  ),
  quiet: (
    <>
      <path d="M4.2 10.8V7.4a3.8 3.8 0 0 1 6.3-2.9M11.8 7.2v3.6l1.2 1.4H3.2M6.6 13.6a1.5 1.5 0 0 0 2.8 0" stroke="currentColor" strokeWidth="1.35" fill="none" strokeLinecap="round" strokeLinejoin="round" /><path d="M2.5 2.5l11 11" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </>
  ),
  popout: (
    <>
      <path d="M9 2.5h4.5V7M13.3 2.7L7.5 8.5" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round" strokeLinejoin="round" /><path d="M11.5 9.5v3a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round" />
    </>
  ),
  /* Popout's mirror (#214): the same box, the arrow coming in. */
  // The list window's side (#337): a window with the list down its left,
  // and a chevron pointing where the conversations go.
  fold: (
    <>
      <rect x="2" y="3" width="12" height="10" rx="1.5" stroke="currentColor" strokeWidth="1.4" fill="none" /><path d="M6 3v10M11 6.5L9.5 8L11 9.5" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  unfold: (
    <>
      <rect x="2" y="3" width="12" height="10" rx="1.5" stroke="currentColor" strokeWidth="1.4" fill="none" /><path d="M6 3v10M9.5 6.5L11 8L9.5 9.5" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  // Conversations beside the list (#337), for Settings → Windows: one
  // window, the list down its left and a conversation's lines beside it.
  beside: (
    <>
      <rect x="1.8" y="2.5" width="12.4" height="11" rx="1.2" stroke="currentColor" strokeWidth="1.35" fill="none" /><path d="M6 2.5v11M3.4 5.5h1.2M3.4 8h1.2M3.4 10.5h1.2M8 9.5h4M8 11.5h2.6" stroke="currentColor" strokeWidth="1.35" fill="none" strokeLinecap="round" />
    </>
  ),
  popin: (
    <>
      <path d="M7.5 4.5v4h4M13.3 2.7L7.7 8.3" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round" strokeLinejoin="round" /><path d="M11.5 9.5v3a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round" />
    </>
  ),
  plus: (
    <>
      <path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </>
  ),
  more: (
    <>
      <circle cx="3.5" cy="8" r="1.3" fill="currentColor" /><circle cx="8" cy="8" r="1.3" fill="currentColor" /><circle cx="12.5" cy="8" r="1.3" fill="currentColor" />
    </>
  ),
  up: (
    <>
      <path d="M4 10l4-4 4 4" stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  down: (
    <>
      <path d="M4 6l4 4 4-4" stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  // More tabs past the row's edge (#979): up and down, turned on their sides.
  left: (
    <>
      <path d="M10 4L6 8l4 4" stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  right: (
    <>
      <path d="M6 4l4 4-4 4" stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  check: (
    <>
      <path d="M3.5 8.4l3 3 6-6.6" stroke="currentColor" strokeWidth="1.7" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  gear: (
    <>
      <path d="M7.03 2.89 L7.17 0.95 L8.83 0.95 L8.97 2.89 A5.2 5.2 0 0 1 10.92 3.70 L12.40 2.42 L13.58 3.60 L12.30 5.08 A5.2 5.2 0 0 1 13.11 7.03 L15.05 7.17 L15.05 8.83 L13.11 8.97 A5.2 5.2 0 0 1 12.30 10.92 L13.58 12.40 L12.40 13.58 L10.92 12.30 A5.2 5.2 0 0 1 8.97 13.11 L8.83 15.05 L7.17 15.05 L7.03 13.11 A5.2 5.2 0 0 1 5.08 12.30 L3.60 13.58 L2.42 12.40 L3.70 10.92 A5.2 5.2 0 0 1 2.89 8.97 L0.95 8.83 L0.95 7.17 L2.89 7.03 A5.2 5.2 0 0 1 3.70 5.08 L2.42 3.60 L3.60 2.42 L5.08 3.70 A5.2 5.2 0 0 1 7.03 2.89 Z" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" /><circle cx="8" cy="8" r="2.1" fill="none" stroke="currentColor" strokeWidth="1.35" />
    </>
  ),
  tag: (
    <>
      <path d="M2.5 8.2V3.3c0-.5.4-.8.8-.8h4.9l5.3 5.3-5.7 5.7z" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" /><circle cx="5.6" cy="5.6" r="1.1" fill="currentColor" />
    </>
  ),
  windows: (
    <>
      <rect x="1.8" y="2.5" width="12.4" height="11" rx="1.6" fill="none" stroke="currentColor" strokeWidth="1.35" /><path d="M1.8 5.6h12.4M6.4 5.6v7.9" stroke="currentColor" strokeWidth="1.35" />
    </>
  ),
  bell: (
    <>
      <path d="M4.2 11.2V7.4a3.8 3.8 0 0 1 7.6 0v3.8l1.2 1.3H3z" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" /><path d="M6.6 13.9a1.5 1.5 0 0 0 2.8 0" stroke="currentColor" strokeWidth="1.35" fill="none" strokeLinecap="round" />
    </>
  ),
  key: (
    <>
      <circle cx="5.4" cy="10.6" r="2.9" fill="none" stroke="currentColor" strokeWidth="1.35" /><path d="M7.5 8.5l5.8-5.8M11.3 4.7l1.6 1.6M9.7 6.3l1.4 1.4" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </>
  ),
  stack: (
    <>
      <path d="M8 2.2l6 3-6 3-6-3z" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" /><path d="M2 8.2l6 3 6-3M2 11l6 3 6-3" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" />
    </>
  ),
  hash: (
    <>
      <path d="M6.2 2.5L5 13.5M11 2.5L9.8 13.5M2.8 5.8h11M2.2 10.2h11" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </>
  ),
  people: (
    <>
      <circle cx="5.6" cy="5.4" r="2.2" fill="none" stroke="currentColor" strokeWidth="1.35" /><circle cx="11.2" cy="6.2" r="1.7" fill="none" stroke="currentColor" strokeWidth="1.35" /><path d="M1.8 13.2c.4-2.2 2-3.5 3.8-3.5s3.4 1.3 3.8 3.5M10 9.7c1.9-.3 3.6.8 4.1 3" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </>
  ),
  house: (
    <>
      <path d="M2.5 7.3L8 2.8l5.5 4.5M4 6.2v7.3h8V6.2" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" strokeLinecap="round" /><path d="M6.8 13.5v-3.3h2.4v3.3" fill="none" stroke="currentColor" strokeWidth="1.35" />
    </>
  ),
  play: (
    <>
      <path d="M5 3.4v9.2l7.4-4.6z" fill="currentColor" />
    </>
  ),
  /* Play's partner (#247): two bars as tall as play's triangle, centered on the grid. */
  pause: (
    <>
      <rect x="4.2" y="3.4" width="2.6" height="9.2" rx=".9" fill="currentColor" /><rect x="9.2" y="3.4" width="2.6" height="9.2" rx=".9" fill="currentColor" />
    </>
  ),
  /* A voice message (#401): record is a dot, stop the square every player
     has, each as tall as play's triangle. */
  record: (
    <>
      <circle cx="8" cy="8" r="4.4" fill="currentColor" />
    </>
  ),
  stop: (
    <>
      <rect x="3.9" y="3.9" width="8.2" height="8.2" rx="1.4" fill="currentColor" />
    </>
  ),
  compose: (
    <>
      <path d="M13.5 8.6v3.9a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1h3.9" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" /><path d="M11.6 2.2l2.2 2.2-5.6 5.6-2.8.6.6-2.8z" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" />
    </>
  ),
  head: (
    <>
      <path d="M2.8 10.5V8.3a5.2 5.2 0 0 1 10.4 0v2.2" stroke="currentColor" strokeWidth="1.4" fill="none" /><rect x="2" y="9.4" width="3.2" height="4.4" rx="1.2" fill="currentColor" /><rect x="10.8" y="9.4" width="3.2" height="4.4" rx="1.2" fill="currentColor" />
    </>
  ),
  headOff: (
    <>
      <path d="M2.8 10.5V8.3a5.2 5.2 0 0 1 10.4 0v2.2" stroke="currentColor" strokeWidth="1.4" fill="none" opacity=".55" /><rect x="2" y="9.4" width="3.2" height="4.4" rx="1.2" fill="currentColor" opacity=".55" /><rect x="10.8" y="9.4" width="3.2" height="4.4" rx="1.2" fill="currentColor" opacity=".55" /><path d="M2.5 2.5l11 11" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </>
  ),
  leave: (
    <>
      <path d="M6.5 2.5H3.3a.8.8 0 0 0-.8.8v9.4c0 .4.4.8.8.8h3.2M10 5l3 3-3 3M13 8H6.5" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  go: (
    <>
      <path d="M5.5 3.5h7v7M12.3 3.7L3.5 12.5" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  intoTabs: (
    <>
      <path d="M1.8 5.5h12.4M1.8 5.5V13a1 1 0 0 0 1 1h10.4a1 1 0 0 0 1-1V5.5M1.8 5.5V3a1 1 0 0 1 1-1h3.4a1 1 0 0 1 .9.6l.6 1.3" stroke="currentColor" strokeWidth="1.35" fill="none" strokeLinejoin="round" /><path d="M8 7.8v4M6.2 10.2L8 12l1.8-1.8" stroke="currentColor" strokeWidth="1.35" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  // Add a reaction (#485): a smaller face with a plus at its shoulder.
  react: (
    <>
      <circle cx="7" cy="9" r="5.2" stroke="currentColor" strokeWidth="1.4" fill="none" />
      <path d="M4.9 10.3c.5.8 1.2 1.3 2.1 1.3s1.6-.5 2.1-1.3" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round" />
      <circle cx="5.3" cy="8" r=".8" fill="currentColor" />
      <circle cx="8.7" cy="8" r=".8" fill="currentColor" />
      <path d="M13 1.5v4M11 3.5h4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </>
  ),
  smile: (
    <>
      <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.4" fill="none" />
      <path d="M5.4 9.4c.6 1 1.5 1.6 2.6 1.6s2-.6 2.6-1.6" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round" />
      <circle cx="6" cy="6.6" r=".9" fill="currentColor" />
      <circle cx="10" cy="6.6" r=".9" fill="currentColor" />
    </>
  ),
  download: (
    <>
      <path d="M8 2.5v7.5M4.8 7l3.2 3.2L11.2 7" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M3 12.8h10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </>
  ),
};
