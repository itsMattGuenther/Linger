import type { CSSProperties } from "react";
import { lookOf, type Theme } from "../core/theme";
import "./ThemeSample.css";

/**
 * A theme in miniature (#964): a title bar, then a list with a row lit for
 * something new, a selected row and a plain one, all drawn with the roles
 * inside the theme's own look, so each is that theme's whatever the page's
 * is. A picture only: the name beside it says which.
 */
export function ThemeSample({ theme }: { theme: Theme }) {
  const { base, tokens } = lookOf(theme);
  return (
    <span className="k-theme-sample" data-kit="ThemeSample" data-theme={base} style={tokens as CSSProperties} aria-hidden="true">
      <span className="k-theme-sample-bar" />
      {(["lit", "selected", "plain"] as const).map((row) => (
        <span key={row} className="k-theme-sample-row" data-row={row}>
          <span className="k-theme-sample-dot" />
          <span className="k-theme-sample-line" />
        </span>
      ))}
    </span>
  );
}
