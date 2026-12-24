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
import { isLight, type ThemeColors, type Tokens, tokensOf } from "./themeColors";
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

/** The theme with this id, or The door for one that's gone. */
export function themeOf(id: ThemeId): Theme {
  return THEMES.find((theme) => theme.id === id) ?? DOOR;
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
    return THEMES.some((theme) => theme.id === id) ? String(id) : DEFAULT_THEME;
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
let worn: ThemeId | null = null;

/** Put a theme on the page: every color token follows `<html>`. */
export function applyTheme(id: ThemeId): void {
  const { base, tokens } = lookOf(themeOf(id));
  const root = document.documentElement;
  root.dataset.theme = base;
  for (const name of TOKEN_NAMES) if (!(name in tokens)) root.style.removeProperty(name);
  for (const [name, value] of Object.entries(tokens)) root.style.setProperty(name, value);
  worn = id;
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
    const { window: ground, light } = themeOf(worn ?? loadTheme());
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
