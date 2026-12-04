import { describe, expect, it, vi } from "vitest";
import type { AuthedApi } from "../../lib/api";
import { CANT_SEE, followLink, followSaying, type LinkServer, linkedHere, openInWords } from "./messageLinks";

// What the server answers, and the browser: stand-ins (#993 review).
const answer = vi.hoisted(() => ({ now: "old" as unknown }));
const opened = vi.hoisted(() => [] as string[]);
vi.mock("../../lib/gateway", () => ({
  openLinked: async () => answer.now,
  serverState: () => ({ dms: [] }),
}));
vi.mock("../../lib/external", () => ({
  openExternal: (url: string) => {
    opened.push(url);
  },
}));

const ID = "0193f5a1b2c37d4e8f90a1b2c3d4e5f6";

function at(baseUrl: string, messageLinks: boolean | undefined): LinkServer {
  return { api: { baseUrl } as unknown as AuthedApi, name: "The Good Company", messageLinks };
}

describe("following a message's link (#993)", () => {
  it("opens in Linger only on the server it's shown on", () => {
    const here = at("https://linger.example", true);
    expect(linkedHere(`https://linger.example/message/${ID}`, here)).toBe(ID);
    // Another server's, signed in to here or not, is any link.
    expect(linkedHere(`https://other.example/message/${ID}`, here)).toBeNull();
    expect(linkedHere(`https://linger.example:8443/message/${ID}`, here)).toBeNull();
    expect(linkedHere("https://linger.example/invite/abcd", here)).toBeNull();
    expect(linkedHere(`https://linger.example/message/${ID}`, null)).toBeNull();
  });

  it("is any link on a server that says it doesn't answer them, and is asked on one that hasn't said yet", () => {
    expect(linkedHere(`https://linger.example/message/${ID}`, at("https://linger.example", false))).toBeNull();
    expect(linkedHere(`https://linger.example/message/${ID}`, at("https://linger.example", undefined))).toBe(ID);
  });
});

describe("a click on a server that hasn't said whether it answers message links (#993 review)", () => {
  it("opens the link in the browser when the server is from before them (405), and says nothing", async () => {
    opened.length = 0;
    answer.now = "old";
    const href = `https://linger.example/message/${ID}`;
    const went: string[] = [];
    await followLink(href, at("https://linger.example", undefined), (roomId) => {
      went.push(roomId);
    });
    expect(opened).toEqual([href]);
    expect(went).toEqual([]);
  });

  it("opens the message when the server answers", async () => {
    opened.length = 0;
    answer.now = { kind: "message", message: { id: ID, room_id: "r-general" } };
    const went: string[] = [];
    await followLink(`https://linger.example/message/${ID}`, at("https://linger.example", undefined), (roomId) => {
      went.push(roomId);
    });
    expect(went).toEqual(["r-general"]);
    expect(opened).toEqual([]);
  });
});

describe("a click on a post's or a reply's link (#991)", () => {
  it("opens the board, as a room, at the reply itself: the board's tab finds the post from it, as for a search hit", async () => {
    opened.length = 0;
    const REPLY = "0193f5a1b2c37d4e8f90a1b2c3d4e5f7";
    answer.now = { kind: "message", message: { id: REPLY, room_id: "b-guides", post_id: ID } };
    const went: [string, string, string][] = [];
    await followLink(`https://linger.example/message/${REPLY}`, at("https://linger.example", true), (roomId, id, conversation) => {
      went.push([roomId, id, conversation]);
    });
    expect(went).toEqual([["b-guides", REPLY, "room"]]);
    expect(opened).toEqual([]);
  });
});

describe("a click the app can't open the message for (#993 review, round 4)", () => {
  const href = `https://linger.example/message/${ID}`;
  const nowhere = () => {
    throw new Error("Nothing should open.");
  };

  it("says to try again when the server didn't answer", async () => {
    answer.now = null;
    await expect(followLink(href, at("https://linger.example", true), nowhere)).rejects.toThrow("Couldn't open that message on The Good Company. Try again.");
  });

  it("says it can't be seen when the server says so", async () => {
    answer.now = { kind: "unseen" };
    await expect(followLink(href, at("https://linger.example", true), nowhere)).rejects.toThrow(CANT_SEE);
  });

  it("says it couldn't open it when another window was asked to and failed, in its own words, not the bus's", async () => {
    answer.now = { kind: "message", message: { id: ID, room_id: "r-general" } };
    const turns = { current: 0 };
    const said: (string | null)[] = [];
    const follow = (link: string) => followLink(link, at("https://linger.example", true), () => openInWords(Promise.reject(new Error("No answer on the window bus."))));
    followSaying(follow, href, turns, (words) => said.push(words));
    await vi.waitFor(() => expect(said).toEqual([null, "Couldn't open that message."]));
    await expect(openInWords(Promise.resolve())).resolves.toBeUndefined();
  });
});

describe("saying why a link couldn't be opened (#993 review)", () => {
  /** A follow that waits until the test settles it. */
  function slow() {
    const settle: ((words: string | null) => void)[] = [];
    const follow = () =>
      new Promise<void>((resolve, reject) =>
        settle.push((words) => {
          if (words === null) resolve();
          else reject(new Error(words));
        }),
      );
    return { follow, settle };
  }

  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("says only the newest click's answer", async () => {
    const { follow, settle } = slow();
    const turns = { current: 0 };
    const said: (string | null)[] = [];
    followSaying(follow, "https://linger.example/message/a", turns, (words) => said.push(words));
    followSaying(follow, "https://linger.example/message/b", turns, (words) => said.push(words));
    // The second answers first, then the first, late.
    settle[1]?.("That message isn't there, or isn't one you can see.");
    await flush();
    settle[0]?.("Couldn't open that message on The Good Company. Try again.");
    await flush();
    expect(said).toEqual([null, null, "That message isn't there, or isn't one you can see."]);
  });

  it("says nothing once something else was said there", async () => {
    const { follow, settle } = slow();
    const turns = { current: 0 };
    const said: (string | null)[] = [];
    followSaying(follow, "https://linger.example/message/a", turns, (words) => said.push(words));
    // A star's line, or a fold.
    turns.current += 1;
    settle[0]?.("That message isn't there, or isn't one you can see.");
    await flush();
    expect(said).toEqual([null]);
  });

  it("says nothing, and clears nothing, for a link that went to the browser", () => {
    const turns = { current: 0 };
    const said: (string | null)[] = [];
    followSaying(() => undefined, "https://example.com", turns, (words) => said.push(words));
    expect(said).toEqual([]);
    expect(turns.current).toBe(0);
  });
});
