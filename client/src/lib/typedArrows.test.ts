import { describe, expect, it } from "vitest";
import { arrowParts } from "./typedArrows";

const arrows = (text: string) => arrowParts(text).filter((part) => part.arrow).map((part) => part.text);

describe("arrowParts (#986)", () => {
  it("finds the arrow before a link, keeping the space after it in the words", () => {
    expect(arrowParts("Linger v0.5.5 Release Notes --> https://github.com/x")).toEqual([
      { text: "Linger v0.5.5 Release Notes ", arrow: false },
      { text: "-->", arrow: true },
      { text: " https://github.com/x", arrow: false },
    ]);
  });

  it("finds every arrow the message faces join, either way round and both ways", () => {
    expect(arrows("a -> b <- c --> d <-- e <-> f <--> g")).toEqual(["->", "<-", "-->", "<--", "<->", "<-->"]);
  });

  it("finds an arrow inside a word", () => {
    expect(arrowParts("x->y")).toEqual([
      { text: "x", arrow: false },
      { text: "->", arrow: true },
      { text: "y", arrow: false },
    ]);
  });

  it("leaves what has no hyphen joined to an arrowhead as words", () => {
    for (const text of ["=> <= >= a - b", "well-known", "<!", "-- >", "< --", "", "plain words"]) {
      expect(arrowParts(text)).toEqual([{ text, arrow: false }]);
    }
  });

  it("takes at most three hyphens into an arrow, so a long divider still wraps", () => {
    const divider = `${"-".repeat(40)}>`;
    expect(arrowParts(divider)).toEqual([
      { text: "-".repeat(37), arrow: false },
      { text: "--->", arrow: true },
    ]);
  });

  it("gives back the words exactly, joined", () => {
    for (const text of ["<!-- note -->", "a-->b-->c", "-><-", "--->>", "<<--", " -> "]) {
      expect(arrowParts(text).map((part) => part.text).join("")).toBe(text);
    }
  });
});
