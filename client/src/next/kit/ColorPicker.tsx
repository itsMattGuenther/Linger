import { type KeyboardEvent, type PointerEvent, useLayoutEffect, useRef, useState } from "react";
import { fromLch, type Lch, lchOf, strongest } from "../core/color";
import "./ColorPicker.css";

/** The strongest color the picker reaches. A few greens and pinks a screen can show are stronger: those can be typed. */
const STRONGEST = 0.26;
/** Below this a color is a grey, and its hue is only noise. */
const GREY = 0.004;
/** How finely the area is painted. The browser smooths it out. */
const ACROSS = 48;
const DOWN = 32;

const within = (value: number, most: number) => Math.min(most, Math.max(0, value));
const around = (hue: number) => ((hue % 360) + 360) % 360;
const STEPS: Record<string, readonly [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };

/** The color there, no stronger than a screen can show. */
const drawn = ([light, strong, hue]: Lch): string => fromLch([light, Math.min(strong, strongest(light, hue)), hue]);
const stripAt = (hue: number): Lch => [0.72, 0.15, hue];

/** Paint every point of a canvas with the color at that point, 0 to 1 across and down. */
function paint(canvas: HTMLCanvasElement | null, width: number, height: number, at: (x: number, y: number) => Lch) {
  const context = canvas?.getContext("2d");
  if (!canvas || !context) return;
  canvas.width = width;
  canvas.height = height;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      context.fillStyle = drawn(at(x / Math.max(1, width - 1), y / Math.max(1, height - 1)));
      context.fillRect(x, y, 1, 1);
    }
  }
}

/** Where a pointer is in an element, 0 to 1 across and down, while it's held. */
function held(event: PointerEvent<HTMLElement>): readonly [number, number] | null {
  if (event.type === "pointerdown") event.currentTarget.setPointerCapture(event.pointerId);
  else if (!event.currentTarget.hasPointerCapture(event.pointerId)) return null;
  const box = event.currentTarget.getBoundingClientRect();
  return [within((event.clientX - box.left) / box.width, 1), within((event.clientY - box.top) / box.height, 1)];
}

/**
 * Choose any color (#1107): how strong it is across, how light it is up, and
 * its hue along the strip under them. The three are OKLCH's, which are even to
 * the eye, so changing the hue doesn't also make a color look lighter.
 *
 * Each is a slider to the keyboard and a screen reader: the arrow keys move
 * it, and it says where it is in words. `onChange` gets `#rrggbb` as you move.
 */
export function ColorPicker({ label, value, onChange }: { label: string; value: string; onChange: (hex: string) => void }) {
  // Where the ring is. A color that came from it isn't read back: the hex is
  // rounded, and a grey or black has no hue left to come back to.
  const [spot, setSpot] = useState(() => ({ hex: value, lch: lchOf(value) }));
  let lch = spot.lch;
  if (spot.hex !== value) {
    const [l, c, h] = lchOf(value);
    lch = [l, c, c < GREY ? spot.lch[2] : h];
  }
  const [light, strong, hue] = lch;
  const put = (next: Lch) => {
    const hex = drawn(next);
    setSpot({ hex, lch: next });
    if (hex !== value) onChange(hex);
  };

  const area = useRef<HTMLCanvasElement | null>(null);
  const strip = useRef<HTMLCanvasElement | null>(null);
  useLayoutEffect(() => paint(area.current, ACROSS, DOWN, (x, y) => [1 - y, x * STRONGEST, hue]), [hue]);
  useLayoutEffect(() => paint(strip.current, 90, 1, (x) => stripAt(x * 360)), []);

  const onArea = (event: PointerEvent<HTMLElement>) => {
    const at = held(event);
    if (at) put([1 - at[1], at[0] * STRONGEST, hue]);
  };
  const onStrip = (event: PointerEvent<HTMLElement>) => {
    const at = held(event);
    if (at) put([light, strong, at[0] * 360]);
  };
  const onKey = (event: KeyboardEvent<HTMLElement>, move: (x: number, y: number) => Lch) => {
    const step = STEPS[event.key];
    if (!step || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    const by = event.shiftKey ? 5 : 1;
    put(move(step[0] * by, step[1] * by));
  };

  const lightness = Math.round(light * 100);
  const strength = Math.round((within(strong, STRONGEST) / STRONGEST) * 100);
  const degrees = Math.round(around(hue)) % 360;
  // The strip's two ends are one hue: held at the right one, the ring stays there.
  const along = hue === 360 ? 1 : around(hue) / 360;
  return (
    <div className="k-color" data-kit="ColorPicker" role="group" aria-label={label}>
      <div
        className="k-color-area"
        role="slider"
        tabIndex={0}
        aria-label="Lightness and strength"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={lightness}
        aria-valuetext={`Lightness ${lightness}%, strength ${strength}%`}
        onPointerDown={onArea}
        onPointerMove={onArea}
        onKeyDown={(event) => onKey(event, (x, y) => [within(light + y * 0.01, 1), within(strong + x * 0.005, STRONGEST), hue])}
      >
        <canvas ref={area} aria-hidden="true" />
        <span className="k-color-ring" style={{ left: `${strength}%`, top: `${100 - lightness}%`, background: value }} />
      </div>
      <div
        className="k-color-hue"
        role="slider"
        tabIndex={0}
        aria-label="Hue"
        aria-valuemin={0}
        aria-valuemax={359}
        aria-valuenow={degrees}
        aria-valuetext={`${degrees} degrees`}
        onPointerDown={onStrip}
        onPointerMove={onStrip}
        onKeyDown={(event) => onKey(event, (x, y) => [light, strong, around(hue + (x + y) * 2)])}
      >
        <canvas ref={strip} aria-hidden="true" />
        <span className="k-color-ring" style={{ left: `${along * 100}%`, top: "50%", background: drawn(stripAt(hue)) }} />
      </div>
    </div>
  );
}
