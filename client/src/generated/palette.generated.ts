// The 16-color name palette as numbers (SPEC §5.4): lightness, strength and hue
// of each key in OKLCH. Generated from `linger-core::palette::PALETTE` by
// `cargo test -p linger-core`, like `palette.generated.css` beside it. Do not edit.
//
// For checking that names can be read on a theme (SPEC §5.3). A name is always
// drawn with its variable, `var(--name-azure)`, never with these.
export const NAME_COLORS = {
  dark: {
    ember: [0.76, 0.13, 32],
    rust: [0.76, 0.13, 50],
    amber: [0.76, 0.13, 68],
    brass: [0.76, 0.13, 90],
    lime: [0.76, 0.13, 118],
    fern: [0.76, 0.13, 145],
    mint: [0.76, 0.13, 162],
    teal: [0.76, 0.13, 180],
    cyan: [0.76, 0.13, 200],
    sky: [0.76, 0.13, 230],
    azure: [0.76, 0.13, 255],
    indigo: [0.76, 0.13, 275],
    violet: [0.76, 0.13, 295],
    orchid: [0.76, 0.13, 320],
    rose: [0.76, 0.13, 350],
    slate: [0.76, 0.02, 250],
  },
  light: {
    ember: [0.5, 0.13, 32],
    rust: [0.5, 0.13, 50],
    amber: [0.5, 0.109, 68],
    brass: [0.5, 0.102, 90],
    lime: [0.5, 0.116, 118],
    fern: [0.5, 0.13, 145],
    mint: [0.5, 0.109, 162],
    teal: [0.5, 0.09, 180],
    cyan: [0.5, 0.085, 200],
    sky: [0.5, 0.099, 230],
    azure: [0.5, 0.13, 255],
    indigo: [0.5, 0.13, 275],
    violet: [0.5, 0.13, 295],
    orchid: [0.5, 0.13, 320],
    rose: [0.5, 0.13, 350],
    slate: [0.5, 0.025, 250],
  },
} as const;
