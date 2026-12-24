import { type CSSProperties, useEffect, useId, useMemo, useRef, useState } from "react";
import { settle, unreadable } from "../../core/readability";
import { lookOf, previewOf, startingColors, themeOf, THEMES, type Theme, type ThemeId } from "../../core/theme";
import { COLOR_LABELS, type ColorName, isLight, MORE_COLORS, type MoreColor, type ThemeColors, tokensOf } from "../../core/themeColors";
import { type NamedColors, themeNameProblem } from "../../core/themeFile";
import { Button, ColorPicker, Icon, Select, TextField } from "../../kit";
import { Note } from "./parts";

/** A theme half made: kept by the Settings window, so looking at another section doesn't lose it. */
export interface Making extends NamedColors {
  /** The theme it began from. */
  from: ThemeId;
  /** One of yours being changed, saved in its place; null for a new one. */
  changing: ThemeId | null;
}

export interface MakerProps {
  /** What's being made, or null while nothing is. */
  making: Making | null;
  /** Start on a new one, from the theme that's on, or on changing one of yours. */
  start: (theme: Theme, changing: boolean) => void;
  /** Every change, as it's made: the whole app wears it at once. */
  onChange: (next: Making) => void;
  /** Keep it and put it on. False when storage refused it, and it's still being made. */
  save: () => boolean;
  /** Stop, with the theme that was on back. */
  cancel: () => void;
}

/** What the maker's page is called, for Settings to put at its top. */
export function makerPage({ changing, name }: Making, yours: readonly Theme[]): { title: string; lead: string } {
  const was = yours.find((theme) => theme.id === changing)?.name ?? name;
  return { title: changing === null ? "Make a theme" : `Change ${was}`, lead: "Linger changes as you do. Nobody else sees it." };
}

const GROUPS: ReadonlyArray<{ heading: string; colors: readonly ColorName[] }> = [
  { heading: "Backgrounds", colors: ["background", "sidebar", "card", "selected", "button"] },
  { heading: "Words", colors: ["text", "quiet"] },
  { heading: "Signals", colors: ["new", "good", "problem", "edge"] },
];
const isMore = (name: ColorName): name is MoreColor => Object.hasOwn(MORE_COLORS, name);
const MORE = Object.keys(COLOR_LABELS).filter((name): name is MoreColor => Object.hasOwn(MORE_COLORS, name));

/** A color as it's typed: `#1b2434`, with or without the #, or the short `#fff`. */
function typedColor(typed: string): string | null {
  const hex = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(typed.trim())?.[1]?.toLowerCase();
  if (!hex) return null;
  return `#${hex.length === 3 ? [...hex].map((digit) => digit + digit).join("") : hex}`;
}

/** How long a color has to stand still before the closest shades are worked out: too slow for every step of a drag. */
const SETTLES_MS = 150;

interface Wrong {
  /** What's wrong, by the color to change. */
  words: ReadonlyMap<ColorName, string>;
  /** The shade that puts each right, or none while it can't be done by itself. */
  shades: ThemeColors | null;
}

/**
 * What can't be read, beside the color to change. While one is dragged, what
 * was said stays where it was until that color reads, and is looked at again
 * once it stands still.
 */
function useWrong(colors: ThemeColors): { wrong: Wrong; reads: boolean } {
  const now = useMemo(() => unreadable(colors), [colors]);
  const reads = now.size === 0;
  const [looked, setLooked] = useState<Wrong>({ words: new Map(), shades: null });
  useEffect(() => {
    if (reads) return;
    const later = setTimeout(() => {
      const settled = settle(colors);
      setLooked(settled ? { words: settled.changed, shades: settled.colors } : { words: unreadable(colors), shades: null });
    }, SETTLES_MS);
    return () => clearTimeout(later);
  }, [colors, reads]);
  const wrong = useMemo(() => ({ ...looked, words: new Map([...looked.words].filter(([name]) => now.has(name))) }), [looked, now]);
  return { wrong, reads };
}

/**
 * Make a theme (SPEC §5.3, #1107): the main colors, the rest under a fold,
 * and the whole app wearing them as they change. Nothing is saved until Save,
 * and Save waits until everything reads.
 */
export function ThemeMaker({ begun, making, onChange, save, cancel, yours }: Omit<MakerProps, "making" | "start"> & { begun: boolean; making: Making; yours: readonly Theme[] }) {
  const { colors, name, changing } = making;
  const [open, setOpen] = useState<ColorName | null>(null);
  const [all, setAll] = useState(() => MORE.some((color) => colors[color] !== undefined));
  const [refused, setRefused] = useState(false);
  const { wrong, reads } = useWrong(colors);
  const tokens = useMemo(() => tokensOf(colors), [colors]);
  const everyTheme = useMemo(() => [...THEMES, ...yours], [yours]);
  const taken = useMemo(() => new Set(everyTheme.flatMap((theme) => (theme.id === changing ? [] : [theme.name]))), [everyTheme, changing]);
  const nameWrong = themeNameProblem(name, taken);
  // This page stays in the last colors that could be read: words made as dark
  // as what's under them would otherwise hide the way back. Everything else
  // wears them as they are. Come back to from another section with colors that
  // can't be read, it starts from the closest ones that can.
  const [readable, setReadable] = useState(() => (reads ? colors : (settle(colors)?.colors ?? startingColors(themeOf(making.from)))));
  if (reads && readable !== colors) setReadable(colors);
  const wearing = useMemo(() => (reads ? null : lookOf(previewOf(readable))), [reads, readable]);
  // Opened for a color that can't be read, the fold stays open once it can: it
  // would shut under the hand that's putting it right.
  if (!all && MORE.some((color) => wrong.words.has(color))) setAll(true);

  const set = (color: ColorName, hex: string) => {
    setRefused(false);
    onChange({ ...making, colors: { ...colors, [color]: hex } });
  };
  /** Back to the one Linger works out. */
  const unset = (color: MoreColor) => {
    const { [color]: _, ...rest } = colors;
    onChange({ ...making, colors: { ...rest, background: colors.background } });
  };
  // Escape puts the open picker away. It never closes the page: that would
  // throw away what's been made (SettingsWindow has the window's own Escape).
  const well = useRef<HTMLElement | null>(null);

  const row = (color: ColorName) => {
    const chosen = colors[color];
    const value = chosen ?? (isMore(color) ? tokens[MORE_COLORS[color]] : undefined) ?? colors.background;
    const shade = wrong.words.has(color) ? wrong.shades?.[color] : undefined;
    return (
      <ColorRow
        key={color}
        label={COLOR_LABELS[color]}
        value={value}
        open={open === color}
        onOpen={(at) => {
          well.current = at;
          setOpen(open === color ? null : color);
        }}
        onChange={(hex) => set(color, hex)}
        wrong={wrong.words.get(color) ?? null}
        better={shade === undefined ? undefined : () => set(color, shade)}
        reset={isMore(color) && chosen !== undefined ? () => unset(color) : undefined}
      />
    );
  };

  const count = wrong.words.size;
  const says = refused
    ? "Couldn't save that here."
    : !reads
      ? count > 1
        ? `${count} colors are hard to read.`
        : "One color is hard to read."
      : name.trim() === ""
        ? "Give it a name to save it."
        : nameWrong
          ? "It needs another name."
          : `${isLight(colors) ? "A light theme" : "A dark theme"}. Everything reads.`;
  return (
    <div
      className="nx-make"
      data-theme={wearing?.base}
      style={wearing?.tokens as CSSProperties | undefined}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || open === null) return;
        event.preventDefault();
        setOpen(null);
        well.current?.focus();
      }}
    >
      <div className="nx-make-top">
        <TextField label="Name" value={name} maxLength={32} autoFocus={begun} onChange={(next) => (setRefused(false), onChange({ ...making, name: next }))} error={nameWrong ?? undefined} />
        {changing === null ? (
          <Select
            label="Start from"
            value={making.from}
            options={everyTheme.map((theme) => ({ value: theme.id, label: theme.name }))}
            onChange={(id) => {
              const from = everyTheme.find((theme) => theme.id === id);
              if (from) onChange({ ...making, from: id, colors: startingColors(from) });
            }}
          />
        ) : null}
      </div>
      {GROUPS.map(({ heading, colors: names }) => (
        <section key={heading} className="nx-make-group" aria-label={heading}>
          <h3 className="nx-set-heading">{heading}</h3>
          {names.map(row)}
        </section>
      ))}
      <section className="nx-make-group" aria-label="All colors">
        <button type="button" className="nx-make-fold" aria-expanded={all} onClick={() => setAll(!all)}>
          <Icon name="caret" size="sm" />
          All colors
        </button>
        {all ? (
          <>
            <Note>Worked out from the ones above, until you change one.</Note>
            {MORE.map(row)}
          </>
        ) : null}
      </section>
      <footer className="nx-make-foot">
        <p className="nx-make-says" role="status" data-tone={refused ? "problem" : undefined}>
          {says}
        </p>
        <div className="nx-make-ends">
          <Button variant="quiet" onClick={cancel}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!reads || nameWrong !== null || name.trim() === ""} onClick={() => setRefused(!save())}>
            Save theme
          </Button>
        </div>
      </footer>
    </div>
  );
}

/** One color: its swatch, its name and its code, the picker under it when it's open, and what's wrong with it. */
function ColorRow({
  label,
  value,
  open,
  onOpen,
  onChange,
  wrong,
  better,
  reset,
}: {
  label: string;
  value: string;
  open: boolean;
  onOpen: (well: HTMLElement) => void;
  onChange: (hex: string) => void;
  wrong: string | null;
  /** Put it right with the closest shade that works, where there is one. */
  better?: () => void;
  /** Set by hand, where Linger works one out: go back to that. */
  reset?: () => void;
}) {
  // What's in the box while it's typed in: half a code isn't a color yet.
  const [typed, setTyped] = useState<string | null>(null);
  const why = useId();
  // One opened low down would otherwise open out of sight.
  const whole = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (open) whole.current?.scrollIntoView({ block: "nearest" });
  }, [open]);
  /** Chosen some other way, so what was typed is over: leaving the box would put it back. */
  const choose = (hex: string) => {
    setTyped(null);
    onChange(hex);
  };
  // Both buttons go once they're pressed, and the keyboard would go with them.
  const wellAt = useRef<HTMLButtonElement | null>(null);
  const andBack = (act: () => void) => () => {
    act();
    wellAt.current?.focus();
  };
  const take = () => {
    const hex = typed === null ? null : typedColor(typed);
    if (hex && hex !== value) onChange(hex);
    setTyped(null);
  };
  return (
    <div className="nx-make-color" ref={whole}>
      <div className="nx-make-line">
        <button
          ref={wellAt}
          type="button"
          className="nx-make-well"
          aria-expanded={open}
          aria-label={`${label}, ${value}`}
          aria-describedby={wrong ? why : undefined}
          onClick={(event) => onOpen(event.currentTarget)}
        >
          <span className="nx-make-swatch" style={{ background: value }} />
          <span className="nx-make-name">{label}</span>
        </button>
        {reset ? (
          <Button size="sm" variant="quiet" onClick={andBack(reset)}>
            Reset
          </Button>
        ) : null}
        <span className="nx-make-code">
          <TextField
            label={`${label}, as a code`}
            hideLabel
            size="sm"
            mono
            literal
            value={typed ?? value}
            onChange={(next) => {
              setTyped(next);
              const hex = typedColor(next);
              // A short code is also the start of a long one, so it waits.
              if (hex && next.trim().replace("#", "").length === 6) onChange(hex);
            }}
            onEnter={take}
            onBlur={take}
          />
        </span>
      </div>
      {wrong ? (
        <div className="nx-make-wrong">
          <span id={why}>{wrong}</span>
          {better ? (
            <Button size="sm" onClick={andBack(better)}>
              Use the closest that works
            </Button>
          ) : null}
        </div>
      ) : null}
      {open ? (
        <div className="nx-make-picker">
          <ColorPicker label={label} value={value} onChange={choose} />
        </div>
      ) : null}
    </div>
  );
}
