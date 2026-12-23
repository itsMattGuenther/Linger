import "./Progress.css";

/**
 * How much of something is done, as a bar the width of whatever holds it. For
 * a wait whose end is known; a wait whose end isn't is a `Spinner`. The words
 * beside it say what's happening: the bar is only how far. It isn't in the
 * lamp, since a wait is nothing new (docs/design/system.md).
 */
export function Progress({ label, percent }: { label: string; percent: number }) {
  const done = Math.min(100, Math.max(0, percent));
  return (
    <span className="k-progress" data-kit="Progress" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={done}>
      <span style={{ width: `${done}%` }} />
    </span>
  );
}
