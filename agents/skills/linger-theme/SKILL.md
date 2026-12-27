---
name: linger-theme
description: >
  Make a color theme for Linger (the small self-hosted chat and voice app for
  friends) from a description, a picture, another app's colors, or the theme
  the person's desktop has on, such as Omarchy's. Use when the user asks for a
  Linger theme, wants Linger to match their desktop, editor or terminal, or
  wants to change a Linger theme file. Writes one small file and says how to
  open it.
---

# Making a theme for Linger

A Linger theme is one small file: a name and colors. You write the file, and
the person opens it in Linger. Linger shows them how it looks before they keep
it, and offers a closer shade for any color that's too hard to read. So a color
that's a little off does no harm, and nothing changes until they press
**Keep it**.

Themes in files came with Linger 0.5.8. If theirs is older, they need to
update first (**Settings → Account & App** says which they have).

## The file

[`example.json`](example.json) is a whole one. Everything in it is needed, and
nothing may be added but the extra colors at the end of this page: Linger
refuses a file with anything else in it.

- `linger-theme` is always the number `1`.
- `name` is up to 32 ordinary characters. Pick a new one: not the name of a
  theme Linger comes with.
- Each color is `#` and six hex digits. No short form, no names, no see-through
  colors.

| Color | What it paints |
|---|---|
| `background` | A window |
| `sidebar` | Lists beside a conversation, and boxes to type in |
| `card` | What stands out from the window: cards, menus, the title bar |
| `selected` | The row you're on, or pointing at |
| `button` | Filled buttons |
| `text` | What people wrote |
| `quiet` | Times, notes and labels |
| `new` | Something new for you, and the main button |
| `good` | It worked |
| `problem` | It didn't |
| `edge` | The edge of the window you're using, and the logo's sign |

## Picking colors that work

- **Decide dark or light first.** Linger tells which it is from `background`
  alone. People's names keep their own colors in every theme, made for dark
  grounds or for paper, so a middle grey suits neither.
  - Dark: keep `background`, `sidebar` and `selected` darker than about
    `#404040`, and `card` darker than about `#2d2d2d`.
  - Light: keep `background`, `sidebar` and `selected` lighter than about
    `#e5e5e5`, and `card` nearly white.
- **Keep the grounds close together**: `sidebar`, `background`, `card` and
  `selected` are small steps of one color. `sidebar` is usually a step darker
  than `background`. On a dark theme, `card` and then `selected` are each a
  step lighter. `button` goes one more step the same way, no further: a
  reaction's count is read on it.
- **`text` and `quiet` have to be readable on all four of them**: a contrast
  of at least 4.5 to 1. Work it out (the WCAG formula) rather than judge by
  eye. `quiet` is the one that usually misses.
- **`new`, `good` and `problem` are read as words too**, so the same goes for
  them. Keep the three easy to tell apart: `new` is the warm one that catches
  the eye, usually amber or the theme's own accent, `good` is a green and
  `problem` is a red.
- Leave the extra colors out unless the person asks for one of them. Linger
  works them out.

## Where the colors come from

**A description** ("a foggy harbor at dawn"): pick the ground first, then one
or two accents that belong to it. Say in a line what you picked and why.

**A picture:** look at it, and take the ground from its largest dark or light
area and the accents from what stands out. With ImageMagick, this lists its
main colors, most common first:

```bash
magick <picture> -resize 200x200 -alpha off +dither -colors 12 -format %c histogram:info: | sort -rn
```

Colors from a photo are rarely usable as they are: keep the hue, and move the
lightness until the rules above hold.

**Another app's colors:** read the theme's own file, or its published colors,
rather than remembering them. If it's a well-known one, look at Linger's list
first (Settings → Appearance → Theme): Monokai, Dracula, Nord, Gruvbox,
Solarized, Tokyo Night, Catppuccin and more are already there. Then:

| Linger | An editor or terminal usually calls it |
|---|---|
| `background` | background |
| `sidebar` | side bar, or a darker background |
| `card` | menu, popup or widget background, or a lighter background |
| `selected` | the current line, or a list's selected row |
| `button` | selection |
| `text` | foreground |
| `quiet` | comments, muted, or the second foreground |
| `new` | yellow, orange, or the accent |
| `good` | green |
| `problem` | red |
| `edge` | the active border, cyan, or the accent |

Read only the theme or color part of another app's settings, and leave the rest
of the file alone: settings can hold passwords and what somebody works on.

**The desktop's theme.** On Omarchy, `omarchy theme current` names the one
that's on, and its colors are in `colors.toml`:

```bash
cat ~/.local/state/omarchy/current/theme/colors.toml 2>/dev/null || cat ~/.config/omarchy/current/theme/colors.toml
```

(It moved, so older versions have it in the second place.) `background`,
`foreground`, `muted`, `selection`, `green` and `red` are what the table above
says. `dark_background` is a good `sidebar`, `lighter_background` a good
`card`, and `yellow` or `accent` a good `new`. `selected` goes a step past
`card`, toward `selection`. If there's no `colors.toml`, read the colors
from the theme's terminal file beside it. Linger already comes with several of
Omarchy's themes, so check the list first.

On another desktop, ask which theme is on, or use the colors of their terminal
or editor.

## Give it to them

1. Write the file in their Downloads folder as `<name> - Linger theme.json`,
   the way Linger names its own. Don't write over a file that's there. If they
   wanted it somewhere else, put it there.
2. Read it back: valid JSON, all eleven colors, and nothing else but any
   of the extra colors below.
3. Tell them how to open it: **Settings → Appearance → Theme**, then **Open a
   theme file**, just under the list. They see it first, and press **Keep it**
   if they like it. If Linger says some colors are too hard to read, taking the
   shades it offers is fine. For a phone, send them the file: a phone can open
   one too.
4. Offer to change it. Write each new try as a file of its own, so they can
   compare.

Don't put it into Linger yourself, and don't open Linger for them: opening it
shows them as online to their friends.

A theme isn't sent anywhere. To share one, they send the file.

## The extra colors

A file can set any of these too. Without them, Linger works each one out from
the eleven above.

| Color | What it paints |
|---|---|
| `backdrop` | Behind windows |
| `menu` | Menus and people's cards |
| `title-top` | The title bar, at its top |
| `title-bottom` | The title bar, at its bottom |
| `button-hover` | A button you're pointing at |
| `second-text` | A step quieter than the text: rows of a list, most icons |
| `faint-icons` | The faintest icons |
| `away` | An away message |
| `line` | Thin lines |
| `outline` | The edges of boxes |
| `outline-hover` | Those edges when you're pointing at them |
| `new-hover` | The main button when you're pointing at it |
| `on-new` | The words on the main button |
| `on-problem` | Words on `problem` |
