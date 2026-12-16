import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthResponse } from "../../generated/AuthResponse";
import type { DeviceLinkWait } from "../../generated/DeviceLinkWait";
import type { User } from "../../generated/User";
import { ApiError, TransportError } from "../../lib/api";
import { codeShowing, showCode } from "./deviceLink";
import {
  ASK_EVERY_MS,
  forgetTicket,
  type Door,
  type Entrance,
  keyringWords,
  type LetInWait,
  loginReady,
  newerAppWords,
  newPasswordReady,
  noteAfter,
  type NoteToKeep,
  noteToKeep,
  noteWords,
  problemIn,
  readPasted,
  registerReady,
  setupReady,
  signInActions,
  stepFor,
  usernameOf,
} from "./signin";

const matt: User = {
  id: "u-matt",
  username: "matt",
  display_name: "Matt",
  is_host: true,
  is_cohost: false,
  style: { font_key: "inter", weight: 400, italic: false, fill: { kind: "solid", color: "azure" }, effect: "none", msg_font_key: null },
  status: null,
  entrance_sound: null,
  last_seen_at: null,
};

/**
 * A server at an address that answers the way it's told to, writing down what
 * it was asked. `oldest` is the oldest app it works with (#793); `healthDown`
 * has only its `/health` not answer.
 */
function doorThat(answers: { setup?: boolean; invite?: boolean; signIn?: boolean; name?: string | null; down?: string; oldest?: string; healthDown?: boolean; claim?: Error }) {
  const asked: string[] = [];
  const tickets: string[] = [];
  const doorAt = (baseUrl: string): Door => ({
    setupPreview: async (token) => {
      asked.push(`${baseUrl} setup ${token}`);
      if (answers.down) throw new Error(answers.down);
      return { valid: answers.setup ?? true };
    },
    invitePreview: async (code) => {
      asked.push(`${baseUrl} invite ${code}`);
      if (answers.down) throw new Error(answers.down);
      return { valid: answers.invite ?? true, server_name: answers.name ?? null };
    },
    signInLinkPreview: async (code) => {
      asked.push(`${baseUrl} sign-in ${code}`);
      if (answers.down) throw new Error(answers.down);
      const valid = answers.signIn ?? true;
      return { valid, server_name: valid ? (answers.name ?? null) : null, username: valid ? "sam" : null, made_by: valid ? "Matt" : null };
    },
    claimDeviceLink: async (code, ticket) => {
      asked.push(`${baseUrl} claim ${code}`);
      tickets.push(ticket);
      if (answers.claim) throw answers.claim;
      return { number: 47, server_name: answers.name ?? "", username: "maya", expires_at: 0 };
    },
    health: async () => {
      asked.push(`${baseUrl} health`);
      if (answers.down) throw new Error(answers.down);
      if (answers.healthDown) throw new Error("Couldn't reach it.");
      return { oldestClient: answers.oldest ?? null };
    },
  });
  return { asked, tickets, doorAt };
}

/** The rest of a server's entrance, for a test that never waits to be let in. */
const NOT_WAITING: Pick<Entrance, "waitDeviceLink" | "logout"> = {
  waitDeviceLink: () => Promise.reject(new Error("not asked")),
  logout: () => Promise.reject(new Error("not asked")),
};

describe("signing in", () => {
  it("reads what was pasted: an invite, a setup link, or a server", () => {
    expect(readPasted("https://home.example/invite/ABCD-1234")).toEqual({ link: { kind: "invite", baseUrl: "https://home.example", code: "ABCD-1234" } });
    expect(readPasted("https://home.example/setup?token=t0k")).toEqual({ link: { kind: "setup", baseUrl: "https://home.example", token: "t0k" } });
    expect(readPasted("home.example")).toEqual({ link: { kind: "server", baseUrl: "https://home.example" } });
    expect(readPasted("   ")).toEqual({ problem: "That doesn't look like a server address or a link." });
    expect(readPasted("ftp://home.example")).toHaveProperty("problem");
  });

  it("keeps a username the way the server does", () => {
    expect(usernameOf("  Matt ")).toBe("matt");
    // Written as Settings shows it (#1059).
    expect(usernameOf(" @Matt")).toBe("matt");
    expect(usernameOf("@ matt ")).toBe("matt");
  });

  it("only lets a form go once it has what it needs", () => {
    expect(loginReady(" ", "x")).toBe(false);
    expect(loginReady("matt", "")).toBe(false);
    expect(loginReady("matt", "x")).toBe(true);
    expect(registerReady("matt", "Matt", "1234567", "1234567")).toBe(false);
    expect(registerReady("matt", "  ", "12345678", "12345678")).toBe(false);
    expect(registerReady("matt", "Ma\u{200B}tt", "12345678", "12345678")).toBe(false);
    expect(registerReady("matt", "Matt", "12345678", "12345678")).toBe(true);
    expect(setupReady(" ", "matt", "Matt", "12345678", "12345678")).toBe(false);
    expect(setupReady("The Good Company", "matt", "Matt", "12345678", "12345678")).toBe(true);
    expect(newPasswordReady("1234567", "1234567")).toBe(false);
    expect(newPasswordReady("12345678", "12345678")).toBe(true);
  });

  it("waits for a new password to be typed the same twice (#1014)", () => {
    expect(newPasswordReady("porch light", "")).toBe(false);
    expect(newPasswordReady("porch light", "porch ligth")).toBe(false);
    expect(newPasswordReady("porch light", "porch light ")).toBe(false);
    expect(registerReady("matt", "Matt", "porch light", "porch lite")).toBe(false);
    expect(registerReady("matt", "Matt", "porch light", "porch light")).toBe(true);
    expect(setupReady("The Good Company", "matt", "Matt", "porch light", "Porch light")).toBe(false);
    expect(setupReady("The Good Company", "matt", "Matt", "porch light", "porch light")).toBe(true);
  });

  it("a working sign-in link leads to choosing a new password for its account; a dead one says so (#581)", async () => {
    expect(readPasted("https://home.example/sign-in/abcd2345")).toEqual({ link: { kind: "signin", baseUrl: "https://home.example", code: "abcd2345" } });
    const ok = doorThat({ name: "The Good Company" });
    expect(await stepFor("https://home.example/sign-in/abcd2345", ok.doorAt)).toEqual({
      step: { kind: "newPassword", baseUrl: "https://home.example", code: "abcd2345", serverName: "The Good Company", username: "sam", madeBy: "Matt" },
    });
    expect(ok.asked).toEqual(["https://home.example sign-in abcd2345"]);
    expect(await stepFor("https://home.example/sign-in/abcd2345", doorThat({ signIn: false }).doorAt)).toEqual({
      problem: "That sign-in link doesn't work any more. It works once, for a day. Ask the host for a new one.",
    });
  });

  it("a working setup link leads to setting the server up; a used one says so", async () => {
    const ok = doorThat({});
    expect(await stepFor("https://home.example/setup?token=t0k", ok.doorAt)).toEqual({ step: { kind: "setup", baseUrl: "https://home.example", token: "t0k" } });
    expect(ok.asked).toEqual(["https://home.example setup t0k"]);
    expect(await stepFor("https://home.example/setup?token=t0k", doorThat({ setup: false }).doorAt)).toEqual({
      problem: "That setup link has already been used. Restart the server for a new one.",
    });
  });

  it("a live invite leads to joining, named for its server; a dead one says so", async () => {
    const ok = doorThat({ name: "The Good Company" });
    expect(await stepFor("https://home.example/invite/ABCD", ok.doorAt)).toEqual({
      step: { kind: "register", baseUrl: "https://home.example", code: "ABCD", serverName: "The Good Company" },
    });
    expect(ok.asked).toEqual(["https://home.example invite ABCD"]);
    expect(await stepFor("https://home.example/invite/ABCD", doorThat({ invite: false }).doorAt)).toEqual({
      problem: "That invite isn't good anymore. Ask for a new one.",
    });
  });

  it("a bare address leads to signing in once something answers there", async () => {
    const ok = doorThat({});
    expect(await stepFor("home.example", ok.doorAt)).toEqual({ step: { kind: "login", baseUrl: "https://home.example", serverName: null } });
    expect(ok.asked).toEqual(["https://home.example health"]);
  });

  it("a server that needs a newer app says so before any form, whatever was pasted (#793)", async () => {
    const words = "This server needs a newer Linger. It works with Linger 0.5.4 or newer. Update Linger, then try again.";
    expect(newerAppWords("0.5.4")).toBe(words);
    // A bare address: the one question it always asks says both.
    const bare = doorThat({ oldest: "0.5.4" });
    expect(await stepFor("home.example", bare.doorAt, "0.5.3")).toEqual({ problem: words });
    expect(bare.asked).toEqual(["https://home.example health"]);
    // A link: asked first, and the link itself is never looked at.
    for (const pasted of ["https://home.example/invite/ABCD", "https://home.example/setup?token=t0k", "https://home.example/sign-in/abcd2345"]) {
      const door = doorThat({ oldest: "0.5.4", name: "The Good Company" });
      expect(await stepFor(pasted, door.doorAt, "0.5.3")).toEqual({ problem: words });
      expect(door.asked).toEqual(["https://home.example health"]);
    }
  });

  it("an app new enough, a server that doesn't say, or a version that can't be read, goes on as before (#793)", async () => {
    const login = { step: { kind: "login", baseUrl: "https://home.example", serverName: null } };
    expect(await stepFor("home.example", doorThat({ oldest: "0.5.4" }).doorAt, "0.5.4")).toEqual(login);
    expect(await stepFor("home.example", doorThat({ oldest: "0.5.4" }).doorAt, "0.6.0")).toEqual(login);
    expect(await stepFor("home.example", doorThat({}).doorAt, "0.5.3")).toEqual(login);
    // Odd versions on either side never block.
    expect(await stepFor("home.example", doorThat({ oldest: "0.5.4" }).doorAt, "0.5.3-dev")).toEqual(login);
    expect(await stepFor("home.example", doorThat({ oldest: "soon" }).doorAt, "0.5.3")).toEqual(login);
    expect(await stepFor("home.example", doorThat({ oldest: "0.5.4" }).doorAt, null)).toEqual(login);
    // A link from a copy that can't read its version asks only what it did.
    const unknown = doorThat({ oldest: "0.5.4", name: "The Good Company" });
    expect(await stepFor("https://home.example/invite/ABCD", unknown.doorAt, null)).toEqual({
      step: { kind: "register", baseUrl: "https://home.example", code: "ABCD", serverName: "The Good Company" },
    });
    expect(unknown.asked).toEqual(["https://home.example invite ABCD"]);
    // A link whose server's /health doesn't answer: its preview still decides.
    const quiet = doorThat({ healthDown: true, name: "The Good Company" });
    expect(await stepFor("https://home.example/invite/ABCD", quiet.doorAt, "0.5.3")).toEqual({
      step: { kind: "register", baseUrl: "https://home.example", code: "ABCD", serverName: "The Good Company" },
    });
    expect(quiet.asked).toEqual(["https://home.example health", "https://home.example invite ABCD"]);
  });

  it("the sign-in screen's check asks with this copy's version (#793)", async () => {
    const door = doorThat({ oldest: "0.5.4" });
    const entrance: Entrance = {
      ...door.doorAt("https://home.example"),
      login: () => Promise.reject(new Error("not asked")),
      register: () => Promise.reject(new Error("not asked")),
      setup: () => Promise.reject(new Error("not asked")),
      redeemSignInLink: () => Promise.reject(new Error("not asked")),
      ...NOT_WAITING,
    };
    const old = signInActions(() => entrance, async () => undefined, async () => "0.5.3");
    expect(await old.check("home.example")).toEqual({ problem: newerAppWords("0.5.4") });
    const unread = signInActions(() => entrance, async () => undefined);
    expect(await unread.check("home.example")).toEqual({ step: { kind: "login", baseUrl: "https://home.example", serverName: null } });
  });

  it("says what went wrong in words, and asks nobody about something that isn't an address", async () => {
    expect(await stepFor("home.example", doorThat({ down: "Couldn't reach home.example." }).doorAt)).toEqual({ problem: "Couldn't reach home.example." });
    const none = doorThat({});
    expect(await stepFor("not a link", none.doorAt)).toEqual({ problem: "That doesn't look like a server address or a link." });
    expect(none.asked).toEqual([]);
    expect(problemIn("thrown string")).toBe("Something went wrong.");
    expect(problemIn(new Error(""))).toBe("Something went wrong.");
  });

  it("sends what was typed the way the server keeps it, keeps a sign-in that works, and says why one didn't", async () => {
    const sent: unknown[] = [];
    const kept: string[] = [];
    const auth: AuthResponse = { access_token: "a", refresh_token: "r", expires_in: 900, user: matt };
    let refuse: string | null = null;
    const entrance: Entrance = {
      ...doorThat({}).doorAt("https://home.example"),
      login: async (request) => {
        sent.push(["login", request]);
        if (refuse) throw new Error(refuse);
        return auth;
      },
      register: async (request) => {
        sent.push(["register", request]);
        return auth;
      },
      setup: async (request) => {
        sent.push(["setup", request]);
        return auth;
      },
      redeemSignInLink: async (request) => {
        sent.push(["sign-in link", request]);
        return auth;
      },
      ...NOT_WAITING,
    };
    const actions = signInActions(
      () => entrance,
      async (baseUrl, got) => {
        expect(got).toBe(auth);
        kept.push(baseUrl);
      },
    );

    expect(await actions.login("https://home.example", "  Matt ", " pass word ")).toBeNull();
    expect(await actions.register("https://home.example", "ABCD", null, "Jules ", " Jules R. ", "12345678")).toBeNull();
    expect(await actions.setup("https://home.example", "t0k", " The Good Company ", "MATT", "Matt", "12345678")).toBeNull();
    expect(await actions.newPassword("https://home.example", "abcd2345", " new pass ")).toBeNull();
    expect(sent).toEqual([
      // A password is sent exactly as typed, spaces and all.
      ["login", { username: "matt", password: " pass word " }],
      ["register", { invite_code: "ABCD", username: "jules", display_name: "Jules R.", password: "12345678" }],
      ["setup", { token: "t0k", server_name: "The Good Company", username: "matt", display_name: "Matt", password: "12345678" }],
      ["sign-in link", { code: "abcd2345", new_password: " new pass " }],
    ]);
    expect(kept).toEqual(["https://home.example", "https://home.example", "https://home.example", "https://home.example"]);

    refuse = "That username and password don't match.";
    expect(await actions.login("https://home.example", "matt", "nope")).toBe("That username and password don't match.");
    expect(kept).toHaveLength(4);
  });

  it("signing in forgets the code the sign-in before it was showing, and a sign-in that fails doesn't (#1086)", async () => {
    const home = "https://treehouse.example";
    const elsewhere = "https://elsewhere.example";
    const auth: AuthResponse = { access_token: "a", refresh_token: "r", expires_in: 900, user: matt };
    let right = false;
    const enter = async () => {
      if (!right) throw new Error("That username and password don't match.");
      return auth;
    };
    const actions = signInActions(
      (baseUrl) => ({ ...doorThat({}).doorAt(baseUrl), login: enter, register: enter, setup: enter, redeemSignInLink: enter, ...NOT_WAITING }),
      async () => undefined,
    );
    showCode(home, "k7qfm2xd", Date.now());
    showCode(elsewhere, "m2xdk7qf", Date.now());
    expect(await actions.login(home, "sam", "wrong")).not.toBeNull();
    expect(codeShowing(home, Date.now())).toBe("k7qfm2xd");
    right = true;
    expect(await actions.login(home, "sam", "a fine password")).toBeNull();
    expect(codeShowing(home, Date.now())).toBeNull();
    expect(codeShowing(elsewhere, Date.now())).toBe("m2xdk7qf");
    showCode(elsewhere, null, Date.now());
  });

  it("joining with a name that looks like somebody's already there says so on the name, and nothing else does (#574)", async () => {
    const LOOKS_TAKEN = "Someone here already goes by a name that looks like that. Try something a little different.";
    let refusal: Error = new ApiError(409, { code: "DISPLAY_NAME_TAKEN", message: LOOKS_TAKEN, retry_after_ms: null });
    const kept: string[] = [];
    const actions = signInActions(
      () => ({
        ...doorThat({}).doorAt("https://home.example"),
        login: async () => Promise.reject(refusal),
        register: async () => Promise.reject(refusal),
        setup: async () => Promise.reject(refusal),
        redeemSignInLink: async () => Promise.reject(refusal),
        ...NOT_WAITING,
      }),
      async (baseUrl) => {
        kept.push(baseUrl);
      },
    );
    expect(await actions.register("https://home.example", "ABCD", null, "callie", "Matt", "12345678")).toEqual({ onName: LOOKS_TAKEN });
    // Any other refusal is the form's, in the server's words.
    refusal = new ApiError(409, { code: "CONFLICT", message: "That username is taken.", retry_after_ms: null });
    expect(await actions.register("https://home.example", "ABCD", null, "matt", "Callie", "12345678")).toBe("That username is taken.");
    refusal = new ApiError(422, { code: "INVITE_INVALID", message: "That invite isn't valid.", retry_after_ms: null });
    expect(await actions.register("https://home.example", "ABCD", null, "callie", "Callie", "12345678")).toBe("That invite isn't valid.");
    expect(kept).toEqual([]);
  });

  it("only making an account comes with a note to keep, with the server's own word on the username (#1087)", async () => {
    const auth: AuthResponse = { access_token: "a", refresh_token: "r", expires_in: 900, user: matt };
    const notes: (NoteToKeep | null)[] = [];
    const actions = signInActions(
      (baseUrl) => ({
        ...doorThat({}).doorAt(baseUrl),
        login: async () => auth,
        register: async () => auth,
        setup: async () => auth,
        redeemSignInLink: async () => auth,
        ...NOT_WAITING,
        waitDeviceLink: async () => ({ state: "in", auth }),
      }),
      async (_, __, note) => {
        notes.push(note);
      },
    );
    const home = "https://treehouse.example";
    await actions.register(home, "ABCD", "The Treehouse", "Maya", "Maya", "12345678");
    await actions.setup(home, "t0k", " The Treehouse ", "Maya", "Maya", "12345678");
    const note = { server: home, name: "The Treehouse", address: "treehouse.example", username: "matt" };
    expect(notes).toEqual([note, note]);

    notes.length = 0;
    await actions.login(home, "matt", "12345678");
    await actions.newPassword(home, "abcd2345", "12345678");
    await actions.letIn(home, "t-1", { left: false, cancelled: false, onReached: () => undefined });
    // A server being tried out on this computer is no use to another device.
    await actions.setup("http://localhost:8420", "t0k", "The Treehouse", "maya", "Maya", "12345678");
    expect(notes).toEqual([null, null, null, null]);
  });

  it("the note has the name, the address and the username, and never writes the address twice (#1087)", () => {
    const words = (baseUrl: string, name: string | null) => {
      const note = noteToKeep(baseUrl, name, "maya");
      return note && noteWords(note);
    };
    expect(words("https://treehouse.example", "The Treehouse")).toBe("The Treehouse on Linger\ntreehouse.example\n@maya");
    // As the sign-in box takes it: the port stays, the https:// doesn't.
    expect(words("https://192.168.1.20:8420", "The Treehouse")).toBe("The Treehouse on Linger\n192.168.1.20:8420\n@maya");
    for (const unnamed of [null, "", "  ", "treehouse.example"]) expect(words("https://treehouse.example", unnamed)).toBe("treehouse.example on Linger\n@maya");
    for (const here of ["http://localhost:8420", "http://127.0.0.1:8420", "https://127.0.0.1:8443"]) expect(words(here, "The Treehouse")).toBeNull();
  });

  it("a sign-in with no note takes away only its own server's, not one for another that nobody has read (#1087)", () => {
    const home = "https://treehouse.example";
    const held = noteToKeep(home, "The Treehouse", "maya");
    const next = noteToKeep("https://elsewhere.example", "Elsewhere", "maya");
    expect(held).not.toBeNull();
    expect(noteAfter(held, "https://elsewhere.example", null)).toBe(held);
    expect(noteAfter(held, home, null)).toBeNull();
    expect(noteAfter(held, "https://elsewhere.example", next)).toBe(next);
    expect(noteAfter(null, home, held)).toBe(held);
  });

  it("a sign-in the computer can't keep says why", async () => {
    const auth: AuthResponse = { access_token: "a", refresh_token: "r", expires_in: 900, user: matt };
    const actions = signInActions(
      () => ({
        ...doorThat({}).doorAt("https://home.example"),
        login: async () => auth,
        register: async () => auth,
        setup: async () => auth,
        redeemSignInLink: async () => auth,
        ...NOT_WAITING,
      }),
      async () => {
        throw new Error("The keyring is locked.");
      },
    );
    expect(await actions.login("https://home.example", "matt", "x")).toBe("The keyring is locked.");
  });

  it("a device that can't keep a sign-in says what that means in plain words, and on Linux how to fix it (#702)", () => {
    expect(keyringWords("this computer", false)).toBe("Linger can't remember your sign-in on this computer, so you'll sign in each time it starts.");
    expect(keyringWords("this phone", false)).toBe("Linger can't remember your sign-in on this phone, so you'll sign in each time it starts.");
    expect(keyringWords("this computer", true)).toBe(
      "Linger can't remember your sign-in on this computer, so you'll sign in each time it starts. Turning on a keyring, such as GNOME Keyring or KWallet, fixes that.",
    );
  });

  it("says nothing a screenshot check would read as the app being broken (#702)", () => {
    // What the AppImage catalog's test flags on a first screen
    // (appimage.github.io code/check-screenshot.sh, its HARD and SOFT words).
    const alarming = /error|fail|could not|cannot|unable to|not found|not installed|fatal|exception|denied|no such file/i;
    for (const words of [keyringWords("this computer", true), keyringWords("this computer", false), keyringWords("this phone", false)]) {
      expect(words).not.toMatch(alarming);
    }
  });
});

// A code another of your devices is showing (#1086): the first to use it has
// it, so it's used once, when Continue is pressed.
describe("being let in by another of your devices (#1086)", () => {
  const HOME = "https://treehouse.example";
  const LINK = `${HOME}/add/k7qfm2xd`;
  const refusal = (status: number, code: "DEVICE_LINK_USED" | "DEVICE_LINK_INVALID" | "NOT_FOUND" | "RATE_LIMITED") =>
    new ApiError(status, { code, message: "In the server's words.", retry_after_ms: null });

  it("uses the code once, and shows the number the server gave", async () => {
    const door = doorThat({ name: "The Treehouse" });
    expect(await stepFor(LINK, door.doorAt)).toEqual({
      step: { kind: "letIn", baseUrl: HOME, serverName: "The Treehouse", username: "maya", ticket: door.tickets[0], number: 47 },
    });
    expect(door.asked).toEqual([`${HOME} claim k7qfm2xd`]);
  });

  it("asks again with the same ticket, kept from before the first ask, until Cancel", async () => {
    // The first reply was lost, so nothing but the ticket is known.
    const lost = doorThat({ claim: new TransportError("Couldn't reach it.") });
    expect(await stepFor(`${HOME}/add/w3erty6u`, lost.doorAt)).toEqual({ problem: "Couldn't reach it." });
    const door = doorThat({ name: "The Treehouse" });
    // Continue pressed again, or the link typed the way people type it.
    await stepFor(`${HOME}/add/w3erty6u`, door.doorAt);
    await stepFor("treehouse.example/add/W3ER-TY6U", door.doorAt);
    // Another code, or the same one at another server, is its own.
    await stepFor(`${HOME}/add/p4rtw8hn`, door.doorAt);
    await stepFor("https://casa.example/add/w3erty6u", door.doorAt);
    const [ticket = ""] = lost.tickets;
    expect(ticket).toMatch(/^[0-9a-f]{64}$/);
    expect(door.tickets.slice(0, 2)).toEqual([ticket, ticket]);
    expect(new Set(door.tickets).size).toBe(3);
    forgetTicket(ticket);
    await stepFor(`${HOME}/add/w3erty6u`, door.doorAt);
    expect(door.tickets.at(-1)).not.toBe(ticket);
  });

  it("a server that needs a newer app says so before the code is spent (#793)", async () => {
    const door = doorThat({ oldest: "0.9.0" });
    expect(await stepFor(LINK, door.doorAt, "0.5.7")).toEqual({ problem: newerAppWords("0.9.0") });
    expect(door.asked).toEqual([`${HOME} health`]);
  });

  it("a code that can't be used says what to do, and the one that lost a race is told to press Don't allow", async () => {
    const said = async (claim: Error) => {
      const answer = await stepFor(LINK, doorThat({ claim }).doorAt);
      return "problem" in answer ? answer.problem : null;
    };
    expect(await said(refusal(409, "DEVICE_LINK_USED"))).toContain("press Don't allow there");
    expect(await said(refusal(422, "DEVICE_LINK_INVALID"))).toContain("Make a new one on your other device.");
    expect(await said(refusal(404, "NOT_FOUND"))).toBe(
      "This server needs an update before a code can sign you in. Enter treehouse.example here instead, and sign in with your password.",
    );
    expect(await said(refusal(429, "RATE_LIMITED"))).toBe("In the server's words.");
  });

  it("the code typed without the address before it says what's missing", async () => {
    const lost = { ...doorThat({}).doorAt("https://k7qf-m2xd"), health: () => Promise.reject(new TransportError("Couldn't reach https://k7qf-m2xd.")) };
    expect(await stepFor("K7QF-m2xd", () => lost)).toEqual({ problem: "That's only the end of the link. Type all of it, starting with the server's address." });
    expect(await stepFor("treehouse", () => lost)).toEqual({ problem: "Couldn't reach https://k7qf-m2xd." });
  });

  describe("once it's used", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    const auth: AuthResponse = { access_token: "a", refresh_token: "r-new", expires_in: 900, user: matt };
    type Said = DeviceLinkWait | Error;

    /** A server that gives each ask the next of these, and the last from then on. */
    function waitingFor(...said: Said[]) {
      let asks = 0;
      const ended: string[] = [];
      const kept: AuthResponse[] = [];
      const entrance: Entrance = {
        ...doorThat({}).doorAt(HOME),
        login: () => Promise.reject(new Error("not asked")),
        register: () => Promise.reject(new Error("not asked")),
        setup: () => Promise.reject(new Error("not asked")),
        redeemSignInLink: () => Promise.reject(new Error("not asked")),
        waitDeviceLink: async (ticket) => {
          expect(ticket).toBe("t-1");
          const next = said[Math.min(asks, said.length - 1)];
          asks += 1;
          if (next === undefined || next instanceof Error) throw next ?? new Error("nothing to say");
          return next;
        },
        logout: async (token) => {
          ended.push(token);
        },
      };
      const actions = signInActions(
        () => entrance,
        async (_, got) => {
          kept.push(got);
        },
      );
      const reached: boolean[] = [];
      const wait: LetInWait = { left: false, cancelled: false, onReached: (one) => reached.push(one) };
      return { ended, kept, reached, wait, asks: () => asks, done: actions.letIn(HOME, "t-1", wait) };
    }

    it("goes on asking, through a lost signal, and signs in once there's a yes", async () => {
      const one = waitingFor({ state: "waiting" }, new TransportError("Couldn't reach it."), new ApiError(503, { code: "INTERNAL", message: "Starting.", retry_after_ms: null }), { state: "in", auth });
      await vi.advanceTimersByTimeAsync(ASK_EVERY_MS * 3);
      expect(await one.done).toBeNull();
      expect(one.reached).toEqual([true, false, false]);
      expect(one.kept).toEqual([auth]);
      expect(one.ended).toEqual([]);
    });

    it("a no, a code that ran out and a server that has forgotten it each say what to do, and it stops asking", async () => {
      const no = waitingFor({ state: "refused" });
      expect(await no.done).toContain("Your other device said no.");
      const over = waitingFor({ state: "waiting" }, { state: "gone" });
      await vi.advanceTimersByTimeAsync(ASK_EVERY_MS);
      expect(await over.done).toContain("Make a new one there.");
      const forgotten = waitingFor(refusal(404, "NOT_FOUND"));
      expect(await forgotten.done).toContain("Make a new one there.");
      await vi.advanceTimersByTimeAsync(ASK_EVERY_MS * 5);
      expect([no.asks(), over.asks(), forgotten.asks()]).toEqual([1, 2, 1]);
      expect([...no.kept, ...over.kept, ...forgotten.kept]).toEqual([]);
    });

    it("a yes that arrives as Cancel is pressed is signed straight out again, not left in the list", async () => {
      const one = waitingFor({ state: "in", auth });
      one.wait.cancelled = true;
      one.wait.left = true;
      expect(await one.done).toBeNull();
      expect(one.kept).toEqual([]);
      expect(one.ended).toEqual(["r-new"]);
    });

    it("a screen that went for another reason leaves the sign-in alone: the next ask gets the same one", async () => {
      const one = waitingFor({ state: "in", auth });
      one.wait.left = true;
      expect(await one.done).toBeNull();
      expect(one.kept).toEqual([]);
      expect(one.ended).toEqual([]);
    });

    it("Cancel after an answer that was lost asks once more, since that may have been the yes", async () => {
      const lost = new TransportError("Couldn't reach it.");
      // In the pause after the lost answer, and while it was on its way.
      for (const paused of [true, false]) {
        const one = waitingFor(lost, { state: "in", auth });
        if (paused) await vi.advanceTimersByTimeAsync(0);
        one.wait.cancelled = true;
        one.wait.left = true;
        await vi.advanceTimersByTimeAsync(ASK_EVERY_MS * 4);
        expect(await one.done).toBeNull();
        expect([one.kept, one.ended, one.asks()]).toEqual([[], ["r-new"], 2]);
      }
      // Once is enough: with no signal it's left for the list.
      const never = waitingFor(lost);
      await vi.advanceTimersByTimeAsync(0);
      never.wait.cancelled = true;
      never.wait.left = true;
      await vi.advanceTimersByTimeAsync(ASK_EVERY_MS * 4);
      expect(await never.done).toBeNull();
      expect([never.ended, never.asks()]).toEqual([[], 2]);
    });

    it("Cancel stops the asking", async () => {
      const one = waitingFor({ state: "waiting" });
      await vi.advanceTimersByTimeAsync(0);
      one.wait.cancelled = true;
      one.wait.left = true;
      await vi.advanceTimersByTimeAsync(ASK_EVERY_MS * 4);
      expect(await one.done).toBeNull();
      expect(one.asks()).toBe(1);
    });
  });
});
