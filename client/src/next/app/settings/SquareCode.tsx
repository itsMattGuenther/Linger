import { useMemo } from "react";
import { encode } from "uqr";

/** The empty edge a reader needs around the squares, in squares (ISO/IEC 18004 asks for four). */
const QUIET = 4;

/**
 * A link as a square code for a phone's camera (#1086). Always dark squares on
 * a light ground, in every theme: plenty of cameras can't read one the other
 * way round. Drawn as one shape, a run of dark squares at a time, and it
 * reaches nothing: the code is worked out here.
 */
export function SquareCode({ link, label }: { link: string; label: string }) {
  const { across, dark } = useMemo(() => drawn(link), [link]);
  return (
    <svg className="nx-set-square" viewBox={`0 0 ${across} ${across}`} shapeRendering="crispEdges" role="img" aria-label={label}>
      <rect className="nx-set-square-light" width={across} height={across} />
      <path className="nx-set-square-dark" d={dark} />
    </svg>
  );
}

/** How many squares across it is, edge included, and the dark ones as a path. */
export function drawn(link: string): { across: number; dark: string } {
  const { size, data } = encode(link, { ecc: "M", border: 0 });
  const runs: string[] = [];
  data.forEach((row, y) => {
    let start: number | null = null;
    // One past the end, so a run that reaches the edge is closed too.
    for (let x = 0; x <= size; x += 1) {
      if (row[x] === true) {
        start ??= x;
      } else if (start !== null) {
        runs.push(`M${start + QUIET} ${y + QUIET}h${x - start}v1h${start - x}z`);
        start = null;
      }
    }
  });
  return { across: size + QUIET * 2, dark: runs.join("") };
}
