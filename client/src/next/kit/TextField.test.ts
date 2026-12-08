/**
 * What only one engine draws, so no browser test here can see it (#1014).
 * WebView2, the Edge engine Linger draws with on Windows, puts a reveal
 * button of its own in a password box. Beside the kit's eye there would be
 * two, disagreeing about whether the password is shown, so TextField.css
 * hides Edge's. Chromium and WebKit drop the rule as unknown, so only reading
 * the stylesheet can tell it's there.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const CSS = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "TextField.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

describe("a password box on Windows", () => {
  it("hides Edge's own reveal button, in a rule of its own", () => {
    // Alone: in a list with another selector, an engine that doesn't know
    // ::-ms-reveal drops the whole rule, the other selector with it.
    const rule = /(^|\})\s*\.k-field-input::-ms-reveal\s*\{([^}]*)\}/.exec(CSS);
    expect(rule, "TextField.css: .k-field-input::-ms-reveal { display: none; }").not.toBeNull();
    expect(rule?.[2]).toMatch(/(^|;)\s*display:\s*none\s*(;|$)/);
  });
});
