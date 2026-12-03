import { describe, expect, it } from "vitest";
import { parsePastedLink } from "./link";
import { messageLinkOf, readMessageLink, serverOfLink } from "./messageLink";

const ID = "0193f5a1b2c37d4e8f90a1b2c3d4e5f6";

describe("a message's link (#993)", () => {
  it("is the server's address, /message/, and the id, and reads back as the same", () => {
    const link = messageLinkOf("https://linger.example", ID);
    expect(link).toBe(`https://linger.example/message/${ID}`);
    expect(messageLinkOf("https://linger.example/", ID)).toBe(link);
    expect(readMessageLink(link)).toEqual({ origin: "https://linger.example", id: ID });
    // A server on this computer, over plain http, with a port.
    expect(readMessageLink(messageLinkOf("http://localhost:8420", ID))).toEqual({ origin: "http://localhost:8420", id: ID });
  });

  it("is only ever that exact shape", () => {
    for (const not of [
      "",
      "linger.example/message/" + ID,
      `https://linger.example/message/${ID.toUpperCase()}`,
      `https://linger.example/message/${ID.slice(0, 31)}`,
      `https://linger.example/message/${ID}0`,
      `https://linger.example/message/${ID}/`,
      `https://linger.example/message/${ID}?next=https://evil.example`,
      `https://linger.example/message/${ID}#x`,
      `https://me@linger.example/message/${ID}`,
      `https://linger.example/messages/${ID}`,
      `https://linger.example/x/message/${ID}`,
      `linger://message?server=linger.example&id=${ID}`,
      `javascript:alert(1)//message/${ID}`,
      "https://linger.example/message/0193f5a1-b2c3-7d4e-8f90-a1b2c3d4e5f6",
    ]) {
      expect(readMessageLink(not), not).toBeNull();
    }
  });

  it("is to whichever signed-in server has its origin", () => {
    const link = readMessageLink(`https://linger.example/message/${ID}`);
    expect(link).not.toBeNull();
    if (link === null) return;
    expect(serverOfLink(["https://other.example", "https://linger.example"], link)).toBe("https://linger.example");
    expect(serverOfLink(["https://other.example", "https://linger.example:8443"], link)).toBeNull();
    expect(serverOfLink([], link)).toBeNull();
  });

  it("pasted in the Server or link box, it's the server's address, as in an app from before", () => {
    expect(parsePastedLink(`https://linger.example/message/${ID}`)).toEqual({ kind: "server", baseUrl: "https://linger.example" });
  });
});
