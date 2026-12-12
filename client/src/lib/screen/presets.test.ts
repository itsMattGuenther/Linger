import { describe, expect, it } from "vitest";
import { CODEC_STRING, EVERY_CODEC, shellCardMakes } from "./presets";

describe("a share's formats", () => {
  it("are every format there's a codec string for, so a shell's frames of each wait for a key frame (#1032)", () => {
    expect([...EVERY_CODEC].sort()).toEqual(Object.keys(CODEC_STRING).sort());
  });

  it("from a shell are the card's in H.264 and AV1, and its VP8 the processor's (#1032)", () => {
    expect([...shellCardMakes(["av1", "avc1", "vp8"])].sort()).toEqual(["av1", "avc1"]);
    expect([...shellCardMakes(["vp8"])]).toEqual([]);
  });
});
