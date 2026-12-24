/**
 * The app's color themes (SPEC §5.3, #963, #1102): which there are, the one
 * this computer or phone has chosen, and putting it on the page.
 *
 * A theme is a set of values for the color tokens. Two kinds:
 *
 * - **Six tuned by hand** are a `[data-theme="<id>"]` block each in
 *   `styles/tokens.css`, The door on `:root`.
 * - **Every other one** is a small file with eleven main colors (`themes/`),
 *   and the rest is worked out (`themeColors.ts`). It goes on as The door's
 *   block, or Daylight's for a light one, with its own values over it on the
 *   element's style. Names, shadows and effects are then those blocks'.
 *
 * Those come with Linger. A person can keep others here too (#1106): opened
 * from a file somebody sent, and theirs alone (`yours`). They're the second
 * kind, whatever they started as.
 *
 * It's chosen per device and never sent anywhere. It's kept and announced to
 * every window like the interface size (`core/appearance.ts`), and a choice
 * storage refuses isn't made (#782).
 *
 * The page puts the saved theme on before it draws, from `public/theme.js`,
 * which `next.html` runs first: the app's own code is a module, which runs
 * only after the page could have drawn The door for a moment. That script
 * can't work a theme's colors out, so what's saved for one that isn't tuned
 * by hand is its id and its colors together, in one write: they can't
 * disagree. The script repeats the key and the six ids, and `theme.test.ts`
 * holds the two together.
 */
import { displayNameProblem } from "../../lib/account";
import { settle } from "./readability";
import { isLight, MAIN_COLORS, MAIN_TOKENS, MORE_COLORS, type ThemeColors, type Tokens, tokensOf } from "./themeColors";
import { type NamedColors, readThemeFile, sameColors, themeFileText } from "./themeFile";
import catppuccinLatte from "../themes/catppuccin-latte.json";
import catppuccinMocha from "../themes/catppuccin-mocha.json";
import dracula from "../themes/dracula.json";
import everforestDark from "../themes/everforest-dark.json";
import everforestLight from "../themes/everforest-light.json";
import gruvboxDark from "../themes/gruvbox-dark.json";
import gruvboxLight from "../themes/gruvbox-light.json";
import kanagawa from "../themes/kanagawa.json";
import monokai from "../themes/monokai.json";
import nord from "../themes/nord.json";
import omarchyRaiders from "../themes/omarchy-raiders.json";
import omarchyThings from "../themes/omarchy-things.json";
import oneDark from "../themes/one-dark.json";
import ozark from "../themes/ozark.json";
import rosePine from "../themes/rose-pine.json";
import rosePineDawn from "../themes/rose-pine-dawn.json";
import solarizedDark from "../themes/solarized-dark.json";
import solarizedLight from "../themes/solarized-light.json";
import thunderTassels from "../themes/thunder-tassels.json";
import tokyoNight from "../themes/tokyo-night.json";

export type ThemeId = string;

export interface Theme {
  id: ThemeId;
  /** The name the picker shows. */
  name: string;
  light: boolean;
  /** Its window color, `--surface-window`: what the shell paints a window before its page draws. */
  window: string;
  /** Its main colors; left out for the six tuned by hand, whose colors are in `tokens.css`. */
  colors?: ThemeColors;
}

/** Today's colors, and what a computer that has chosen nothing gets. */
const DOOR: Theme = { id: "door", name: "The door", light: false, window: "#131a28" };

/** Linger's own six, each a block in `tokens.css`, which `contrast.test.ts` holds these to. */
export const TUNED: readonly Theme[] = [
  DOOR,
  { id: "after-dark", name: "After dark", light: false, window: "#090a0d" },
  { id: "porch-light", name: "Porch light", light: false, window: "#1c1714" },
  { id: "dusk", name: "Dusk", light: false, window: "#212f58" },
  { id: "original", name: "The original", light: false, window: "#011333" },
  { id: "daylight", name: "Daylight", light: true, window: "#f6f8fb" },
];

function fromFile(id: ThemeId, { name, colors }: { name: string; colors: ThemeColors }): Theme {
  return { id, name, light: isLight(colors), window: colors.background, colors };
}

/** A theme that's only being looked at: nowhere kept, and not one to choose. */
export function previewOf(colors: ThemeColors): Theme {
  return fromFile("preview", { name: "", colors });
}

/** Every theme Linger comes with, in the picker's order: its own first, then the rest as people know them. */
export const THEMES: readonly Theme[] = [
  ...TUNED,
  fromFile("monokai", monokai),
  fromFile("dracula", dracula),
  fromFile("nord", nord),
  fromFile("gruvbox-dark", gruvboxDark),
  fromFile("solarized-dark", solarizedDark),
  fromFile("one-dark", oneDark),
  fromFile("tokyo-night", tokyoNight),
  fromFile("catppuccin-mocha", catppuccinMocha),
  fromFile("rose-pine", rosePine),
  fromFile("everforest-dark", everforestDark),
  fromFile("kanagawa", kanagawa),
  fromFile("omarchy-raiders", omarchyRaiders),
  fromFile("omarchy-things", omarchyThings),
  fromFile("ozark", ozark),
  fromFile("thunder-tassels", thunderTassels),
  fromFile("solarized-light", solarizedLight),
  fromFile("gruvbox-light", gruvboxLight),
  fromFile("catppuccin-latte", catppuccinLatte),
  fromFile("rose-pine-dawn", rosePineDawn),
  fromFile("everforest-light", everforestLight),
];

export const DEFAULT_THEME: ThemeId = DOOR.id;

/** Where a person's own themes are kept on this computer or phone: a list of ids, each with its theme file's words. */
const YOURS_KEY = "linger.next.themes";
/** Ids of a person's own start with it, so none is ever one of Linger's. */
const YOURS = "yours-";

let read: { saved: string; themes: readonly Theme[] } = { saved: "", themes: [] };

/**
 * The themes kept here, oldest first. Each goes through the same reader a file
 * does: one that can't be read any more isn't shown.
 */
export function yours(): readonly Theme[] {
  let saved: string;
  try {
    saved = window.localStorage.getItem(YOURS_KEY) ?? "";
  } catch {
    return [];
  }
  // The same words, the same themes: a picture and its tokens are worked out once.
  if (saved === read.saved) return read.themes;
  let list: unknown = [];
  try {
    list = JSON.parse(saved || "[]");
  } catch {
    // Not ours, or half written: there are none.
  }
  const themes = (Array.isArray(list) ? list : []).flatMap((each: unknown): Theme[] => {
    if (!Array.isArray(each) || typeof each[0] !== "string" || !each[0].startsWith(YOURS) || typeof each[1] !== "string") return [];
    const theme = readThemeFile(each[1]);
    return theme.ok ? [fromFile(each[0], theme)] : [];
  });
  read = { saved, themes };
  return themes;
}

export const isYours = (theme: Theme): boolean => theme.id.startsWith(YOURS);

function saveYours(themes: readonly Theme[]): boolean {
  try {
    window.localStorage.setItem(YOURS_KEY, JSON.stringify(themes.flatMap(({ id, name, colors }) => (colors ? [[id, themeFileText({ name, colors })]] : []))));
    return true;
  } catch {
    return false;
  }
}

/**
 * "Lake 2", for "Lake" and 2. A long name is cut to make room for the number,
 * a whole letter or emoji at a time and until it's a name that can be used:
 * half of a joined emoji isn't one, and a theme kept under it couldn't be read
 * back.
 */
function numbered(name: string, n: number): string {
  const letters = Array.from(new Intl.Segmenter().segment(name), ({ segment }) => segment);
  for (; letters.length > 0; letters.pop()) {
    const tried = `${letters.join("").trim()} ${n}`;
    if (displayNameProblem(tried) === null) return tried;
  }
  return `Theme ${n}`;
}

/** A name nothing in the list has: "Lake", then "Lake 2". */
export function freeName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) return name;
  for (let n = 2; ; n += 1) {
    const tried = numbered(name, n);
    if (!taken.has(tried)) return tried;
  }
}

/** Whether a theme listed as `listed` may be one that came in as `name`: "Lake 2" is what a second "Lake" is called here. */
function cameAs(listed: string, name: string): boolean {
  const n = / (\d{1,4})$/.exec(listed)?.[1];
  return listed === name || (n !== undefined && listed === numbered(name, Number(n)));
}

/**
 * Keep a theme here. One that's already here, or that Linger comes with, is
 * that one, not a second of it. Answers with its id, or null when storage
 * refused and nothing was kept.
 */
export function keepTheme(theme: NamedColors): ThemeId | null {
  const all = [...THEMES, ...yours()];
  const same = all.find((each) => cameAs(each.name, theme.name) && sameColors(theme.colors, colorsOf(each)));
  if (same) return same.id;
  const id = `${YOURS}${crypto.randomUUID()}`;
  const name = freeName(theme.name, new Set(all.map((each) => each.name)));
  return saveYours([...yours(), fromFile(id, { name, colors: theme.colors })]) ? id : null;
}

/**
 * Put a theme made here back in its place, changed (#1107): the same theme
 * under the same id, so it stays on if it was. Says whether storage took it.
 */
export function changeTheme(id: ThemeId, { name, colors }: NamedColors): boolean {
  return saveYours(yours().map((theme) => (theme.id === id ? fromFile(id, { name, colors }) : theme)));
}

/** Take a theme kept here away. Says whether storage took it. If it was on, choose another after: `loadTheme` already says The door. */
export function removeTheme(id: ThemeId): boolean {
  return saveYours(yours().filter((theme) => theme.id !== id));
}

/**
 * Every color a theme's file has. One of the six tuned by hand has no file, so
 * what its block in `tokens.css` sets is read off the page: the main colors, and
 * all the others, since it was tuned rather than worked out.
 */
export function colorsOf(theme: Theme): ThemeColors {
  if (theme.colors) return theme.colors;
  const wearing = document.createElement("span");
  wearing.dataset.theme = theme.id;
  wearing.hidden = true;
  document.body.append(wearing);
  const style = getComputedStyle(wearing);
  const at = (token: string) => style.getPropertyValue(token).trim().toLowerCase();
  const main = Object.fromEntries(MAIN_COLORS.map((name) => [name, at(MAIN_TOKENS[name])]));
  const more = Object.fromEntries(Object.entries(MORE_COLORS).map(([name, token]) => [name, at(token)]));
  wearing.remove();
  const file = readThemeFile(JSON.stringify({ "linger-theme": 1, name: theme.name, colors: { ...main, ...more } }));
  if (!file.ok) throw new Error(`${theme.id} in tokens.css isn't a theme: ${file.words}`);
  return file.colors;
}

/**
 * The colors making a theme starts with, from any theme (#1107). One of the
 * six tuned by hand gives only its main ones: all the others are set in its
 * block, so handed over they'd stay put, a navy title bar over a window made
 * green. Worked out instead, they follow. What's worked out may miss by a
 * hair what was tuned to pass, so it's put right before anybody starts.
 */
export function startingColors(theme: Theme): ThemeColors {
  if (theme.colors) return theme.colors;
  const all = colorsOf(theme);
  const main = Object.fromEntries(MAIN_COLORS.map((name) => [name, all[name]]));
  const file = readThemeFile(JSON.stringify({ "linger-theme": 1, name: theme.name, colors: main }));
  return (file.ok && settle(file.colors)?.colors) || all;
}

/** The theme with this id, or The door for one that's gone. */
export function themeOf(id: ThemeId): Theme {
  return THEMES.find((theme) => theme.id === id) ?? yours().find((theme) => theme.id === id) ?? DOOR;
}

/**
 * What an element wears to show a theme: whose block in `tokens.css` it
 * stands on, as its `data-theme`, and the theme's own colors over that, on
 * its style. The page wears one, and so does each picture in the picker.
 */
export interface Look {
  base: ThemeId;
  tokens: Tokens;
}

const looks = new WeakMap<Theme, Look>();

export function lookOf(theme: Theme): Look {
  const known = looks.get(theme);
  if (known) return known;
  const look = theme.colors ? { base: theme.light ? "daylight" : DOOR.id, tokens: tokensOf(theme.colors) } : { base: theme.id, tokens: {} };
  looks.set(theme, look);
  return look;
}

/** Every token a look can set, so putting one on takes the last one's off. */
const TOKEN_NAMES = Object.keys(tokensOf(monokai.colors));

/** Where the choice is kept on this computer or phone. `public/theme.js` reads it too. */
export const THEME_KEY = "linger.next.theme";

/** What's kept for a theme: its id, and its look with it unless `tokens.css` has it. */
function kept(theme: Theme): string {
  return theme.colors ? JSON.stringify({ id: theme.id, ...lookOf(theme) }) : theme.id;
}

/** The id in what was kept, whichever way it was written. */
function idIn(saved: string): unknown {
  if (!saved.startsWith("{")) return saved;
  const read: unknown = JSON.parse(saved);
  return typeof read === "object" && read !== null && "id" in read ? read.id : null;
}

/** The theme chosen here; The door for nothing saved, a theme that's gone, or storage that won't answer. */
export function loadTheme(): ThemeId {
  try {
    const id = idIn(window.localStorage.getItem(THEME_KEY) ?? "");
    return typeof id === "string" && themeOf(id).id === id ? id : DEFAULT_THEME;
  } catch {
    return DEFAULT_THEME;
  }
}

/** Save a theme; announce it with `announceAppearance`. Says whether storage took it. */
export function saveTheme(id: ThemeId): boolean {
  try {
    window.localStorage.setItem(THEME_KEY, kept(themeOf(id)));
    return true;
  } catch {
    // Storage refused: nothing changes, and Settings says so (#782).
    return false;
  }
}

/**
 * Keep what's saved what this version of Linger would save. An update can
 * change a theme's shade, or drop a theme, and the colors kept beside the id
 * are the last version's: every window would open in those for a moment, and
 * then change. Only the list does it, once, as it starts.
 */
export function renewTheme(): void {
  try {
    const saved = window.localStorage.getItem(THEME_KEY);
    const theme = themeOf(loadTheme());
    if (saved !== null && saved !== kept(theme)) saveTheme(theme.id);
  } catch {
    // Storage switched off: nothing is kept.
  }
}

/** The theme this page has on, once the app has put one on. */
let worn: Theme | null = null;

/** Put a theme on the page: every color token follows `<html>`. */
export function applyTheme(theme: Theme): void {
  const { base, tokens } = lookOf(theme);
  const root = document.documentElement;
  root.dataset.theme = base;
  for (const name of TOKEN_NAMES) if (!(name in tokens)) root.style.removeProperty(name);
  for (const [name, value] of Object.entries(tokens)) root.style.setProperty(name, value);
  worn = theme;
}

type Call = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

/**
 * Tell the shell the theme on this page now, and again whenever it changes
 * (#965), so what the shell draws itself follows it: on a computer the
 * color every window shows before its page draws (`src-tauri/src/theme.rs`),
 * which a light theme can't leave dark (at start Linger opens on The door's
 * navy everywhere, before any page can say); on a phone the status bar's and
 * navigation bar's icons, dark on a light theme and light on a dark one. It
 * crosses as the window color and whether it's light, which is all the shell
 * draws from: a list of themes there would be a second one to keep. Only the
 * window that owns the shell's state calls it: the list, on a computer and a
 * phone. `hear` is how the page hears it has applied the look
 * (`onAppearance`); a shell that can't take the theme changes nothing, and is
 * told again at the next change. One theme is told at a time, each after the
 * shell has answered the one before: a phone's shell does each on a thread of
 * its own, and two at once (the arrow keys moving through the picker) could
 * land the other way round, leaving the bars on the older one.
 */
export function followThemeInShell(hear: (listener: () => void) => () => void, call: Call): () => void {
  let told: string | null = null;
  let turn: Promise<void> = Promise.resolve();
  const tell = () => {
    const { window: ground, light } = worn ?? themeOf(loadTheme());
    const says = `${ground} ${light ? "light" : "dark"}`;
    if (says === told) return;
    told = says;
    turn = turn
      .then(() => call("app_theme", { ground: [1, 3, 5].map((at) => Number.parseInt(ground.slice(at, at + 2), 16)), light }))
      .then(
        () => undefined,
        () => {
          // Not taken: the next look this page applies tells it again.
          if (told === says) told = null;
        },
      );
  };
  tell();
  return hear(tell);
}
