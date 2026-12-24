import { type CSSProperties, useEffect, useMemo, useRef, useState } from "react";
import { type Settled, settle, unreadable } from "../../core/readability";
import { colorsOf, isYours, lookOf, previewOf, type Theme, type ThemeId } from "../../core/theme";
import { COLOR_LABELS, isLight, type ThemeColors } from "../../core/themeColors";
import { FILE_LIMIT_BYTES, type NamedColors, readThemeFile } from "../../core/themeFile";
import { Button } from "../../kit";
import { useBackButton } from "../useBackButton";
import { Note } from "./parts";

/** Themes as files (#1106): the ones kept here, and what can be done with one. */
export interface ThemeFilesProps {
  /** The themes kept on this computer or phone. */
  yours: readonly Theme[];
  /** Keep one and put it on. False when storage refused it. */
  keep: (theme: NamedColors) => boolean;
  /** Take one kept here away. False when storage refused. */
  remove: (id: ThemeId) => boolean;
  /**
   * Save one as a file, and answer with its name and folder; refuse with why,
   * in words. Left out on a phone: making and sending themes is for a computer.
   */
  save?: (theme: NamedColors) => Promise<{ name: string; folder: string }>;
}

/** A person, waiting on an answer, looks at one of these at a time. */
type Doing = { kind: "opened"; theme: NamedColors } | { kind: "removing" } | { kind: "said"; words: string; tone: "status" | "problem" } | null;

/**
 * Under the picker: open a theme somebody sent, save the one that's on, and
 * remove one kept here. An opened theme is shown first, and nothing about the
 * app changes until it's kept.
 */
export function ThemeFiles({
  theme,
  files,
  make,
  phone,
}: {
  theme: Theme;
  files: ThemeFilesProps;
  /** Make a new theme from the one that's on, or change one of yours (#1107). Left out on a phone, as saving is. */
  make?: (theme: Theme, changing: boolean) => void;
  phone: boolean;
}) {
  const [doing, setDoing] = useState<Doing>(null);
  const [saving, setSaving] = useState(false);
  /** A save that failed while something else was being looked at: said after, until something's opened or saved again. */
  const [unsaved, setUnsaved] = useState<string | null>(null);
  const input = useRef<HTMLInputElement | null>(null);
  const buttons = useRef<HTMLDivElement | null>(null);
  /** The latest thing asked for, so a slow file or save can't answer over a newer one. */
  const turn = useRef(0);
  /** The latest save, so its button stops waiting when it's over, whatever was asked for since. */
  const saves = useRef(0);

  // What was said, or asked, was about the theme that was on.
  useEffect(() => {
    turn.current += 1;
    setSaving(false);
    setDoing((now) => (now?.kind === "opened" ? now : null));
  }, [theme.id]);
  useEffect(
    () => () => {
      turn.current += 1;
    },
    [],
  );

  const say = (words: string, tone: "status" | "problem" = "problem") => setDoing({ kind: "said", words, tone });
  /** Back to the buttons, with the focus on the one it started from. */
  const done = (from: "open" | "remove") => {
    setDoing(null);
    requestAnimationFrame(() => {
      const at = (what: string) => buttons.current?.querySelector<HTMLElement>(`[data-do="${what}"] button`);
      // Remove goes with the theme it removed.
      (at(from) ?? at("open"))?.focus();
    });
  };
  useBackButton(phone && (doing?.kind === "opened" || doing?.kind === "removing"), () => done(doing?.kind === "removing" ? "remove" : "open"));

  const open = async (file: File) => {
    const mine = ++turn.current;
    setUnsaved(null);
    const words = file.size > FILE_LIMIT_BYTES ? null : await file.text().catch(() => undefined);
    if (mine !== turn.current) return;
    if (words === undefined) return say("Couldn't read that file.");
    if (words === null) return say("That file is too big to be a theme.");
    const read = readThemeFile(words);
    if (read.ok) setDoing({ kind: "opened", theme: { name: read.name, colors: read.colors } });
    else say(read.words);
  };

  const save = async (put: NonNullable<ThemeFilesProps["save"]>) => {
    const mine = ++turn.current;
    const mySave = ++saves.current;
    setDoing(null);
    setUnsaved(null);
    setSaving(true);
    let answer: [string, "status" | "problem"];
    try {
      const { name, folder } = await put({ name: theme.name, colors: colorsOf(theme) });
      answer = [`Saved in ${folder}, as ${name}`, "status"];
    } catch (why: unknown) {
      answer = [typeof why === "string" ? why : "Couldn't save the file.", "problem"];
    }
    if (mySave === saves.current) setSaving(false);
    if (mine === turn.current) say(...answer);
    else if (answer[1] === "problem") setUnsaved(`${theme.name} wasn't saved as a file. ${answer[0]}`);
  };

  return (
    <>
      {doing?.kind === "opened" ? (
        <OpenedTheme
          theme={doing.theme}
          onKeep={(settled) => {
            if (files.keep(settled)) done("open");
            else say("Couldn't save that here.");
          }}
          onDrop={() => done("open")}
        />
      ) : doing?.kind === "removing" ? (
        <div className="nx-set-theme-ask" role="group" aria-label={`Remove ${theme.name}?`}>
          <Note tone="status">
            Remove <strong className="nx-set-theme-asked">{theme.name}</strong>? To get it back you'd need its file.
          </Note>
          <span className="nx-set-buttons">
            <Button variant="quiet" onClick={() => done("remove")}>
              Keep it
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                if (files.remove(theme.id)) done("open");
                else say("Couldn't remove that here.");
              }}
            >
              Remove
            </Button>
          </span>
        </div>
      ) : (
        <div className="nx-set-theme-buttons" ref={buttons}>
          {make ? (
            <span data-do="make">
              <Button icon="pencil" onClick={() => make(theme, false)}>
                Make your own
              </Button>
            </span>
          ) : null}
          <span data-do="open">
            <Button icon="file" onClick={() => input.current?.click()}>
              Open a theme file
            </Button>
          </span>
          {files.save ? (
            <Button icon="download" variant="quiet" busy={saving} onClick={() => files.save && void save(files.save)}>
              Save as a file
            </Button>
          ) : null}
          {make && isYours(theme) ? (
            <Button variant="quiet" onClick={() => make(theme, true)}>
              Change
            </Button>
          ) : null}
          {isYours(theme) ? (
            <span data-do="remove">
              <Button variant="quiet" onClick={() => setDoing({ kind: "removing" })}>
                Remove
              </Button>
            </span>
          ) : null}
        </div>
      )}
      {/* Which files to offer, on a computer. A phone goes by what sent the file says it is, which for one from a chat is often nothing, and would grey it out. */}
      <input
        ref={input}
        type="file"
        accept={phone ? undefined : ".json,application/json"}
        hidden
        aria-hidden="true"
        tabIndex={-1}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void open(file);
        }}
      />
      {doing?.kind === "said" ? <Note tone={doing.tone}>{doing.words}</Note> : null}
      {unsaved && doing?.kind !== "opened" && doing?.kind !== "removing" ? <Note tone="problem">{unsaved}</Note> : null}
    </>
  );
}

/** A theme from a file, before it's kept: how it looks, what in it can't be read, and Keep. */
function OpenedTheme({ theme, onKeep, onDrop }: { theme: NamedColors; onKeep: (theme: NamedColors) => void; onDrop: () => void }) {
  const box = useRef<HTMLElement | null>(null);
  const [fixed, setFixed] = useState(false);
  const reads = useMemo(() => unreadable(theme.colors).size === 0, [theme]);
  const settled = useMemo<Settled | null>(() => (reads ? { colors: theme.colors, changed: new Map() } : settle(theme.colors)), [reads, theme]);
  // Another file opened over this one is looked at afresh.
  useEffect(() => {
    setFixed(false);
    box.current?.focus();
  }, [theme]);
  const colors = fixed && settled ? settled.colors : theme.colors;
  const changed = settled ? [...settled.changed] : [];
  const kind = isLight(colors) ? "A light theme" : "A dark theme";
  return (
    <section ref={box} className="nx-set-theme-opened" aria-label={`${theme.name}, a theme you opened`} tabIndex={-1}>
      <ThemeLook colors={colors} />
      <div className="nx-set-theme-words">
        <p className="nx-set-theme-name">{theme.name}</p>
        <Note>{kind}. Only you see it.</Note>
      </div>
      {reads ? null : !settled ? (
        <Note tone="problem">Its colors are too close together to read, and Linger can't fix that by itself. Whoever made it can.</Note>
      ) : (
        <>
          <Note tone={fixed ? "status" : "problem"}>
            {fixed ? "Changed so it can be read:" : changed.length === 1 ? "One color is hard to read, so it can't be kept as it is:" : `${changed.length} colors are hard to read, so it can't be kept as it is:`}
          </Note>
          <ul className="nx-set-theme-fixes">
            {changed.map(([name, words]) => (
              <li key={name}>
                <span className="nx-set-theme-wells" aria-hidden="true">
                  <span style={{ background: theme.colors[name] }} />
                  <span style={{ background: settled.colors[name] }} />
                </span>
                <span>
                  <span className="nx-set-theme-color">{COLOR_LABELS[name]}</span>
                  {fixed ? null : ` ${words}`}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      <span className="nx-set-buttons">
        <Button variant="quiet" onClick={onDrop}>
          Not now
        </Button>
        {reads || fixed ? (
          <Button variant="primary" onClick={() => onKeep({ name: theme.name, colors })}>
            Keep it
          </Button>
        ) : settled ? (
          <Button variant="primary" onClick={() => setFixed(true)}>
            Use the closest shades
          </Button>
        ) : null}
      </span>
    </section>
  );
}

/**
 * Linger in miniature, in a theme's own colors: a list with something new, the
 * row you're on, somebody's words and a button. No names: those are the page's
 * colors, light or dark, and not this theme's to show.
 */
function ThemeLook({ colors }: { colors: ThemeColors }) {
  const { base, tokens } = useMemo(() => lookOf(previewOf(colors)), [colors]);
  return (
    <div className="nx-set-theme-look" data-theme={base} style={tokens as CSSProperties} aria-hidden="true">
      <div className="nx-set-theme-list">
        <span data-row="lit">Something new</span>
        <span data-row="on">This room</span>
        <span>Another room</span>
      </div>
      <div className="nx-set-theme-chat">
        <span className="nx-set-theme-time">10:49 PM</span>
        <span>Door's open if anybody wants to drop in.</span>
        <span className="nx-set-theme-join">Join</span>
      </div>
    </div>
  );
}
