import { describe, expect, it } from "vitest";
import type { DeviceKind } from "../../generated/DeviceKind";
import type { SignIn } from "../../generated/SignIn";
import { ApiError, TransportError } from "../../lib/api";
import { askSignIns, endSignIn, signInRows } from "./signIns";

const at = (month: number, day: number, hour = 12, minute = 0) => new Date(2026, month - 1, day, hour, minute).getTime();
const NOW = at(12, 16, 20);

const signIn = (id: string, device: DeviceKind | null, signedIn: number, lastUsed: number, thisOne = false): SignIn => ({
  id,
  device,
  signed_in_at: signedIn,
  last_used_at: lastUsed,
  this_one: thisOne,
});

const refused = (status: number, code: ApiError["code"], message: string) => new ApiError(status, { code, message, retry_after_ms: null });

describe("signInRows", () => {
  it("says this device by what it runs and since when, and the others by kind and when", () => {
    const rows = signInRows(
      [
        signIn("a", "windows", at(10, 3), NOW, true),
        signIn("b", "iphone", at(10, 3), at(12, 15)),
        signIn("c", "mac", at(12, 14), at(12, 16, 9, 5)),
        signIn("d", "linux", at(11, 2), at(11, 30)),
        signIn("e", "android", at(11, 3), at(11, 30)),
      ],
      NOW,
      false,
    );
    expect(rows.map((row) => row.title)).toEqual(["This computer", "iPhone", "Mac", "Linux computer", "Android phone"]);
    expect(rows.map((row) => row.line.replace(/\s/g, " "))).toEqual([
      "Windows, since October 3",
      "Last used yesterday, signed in on October 3",
      "Last used at 9:05 AM, signed in on Monday",
      "Last used on November 30, signed in on November 2",
      "Last used on November 30, signed in on November 3",
    ]);
    expect(rows.map((row) => row.thisOne)).toEqual([true, false, false, false, false]);
  });

  it("says this phone on a phone", () => {
    expect(signInRows([signIn("a", "iphone", at(12, 15), NOW, true)], NOW, true)[0]).toEqual({ id: "a", title: "This phone", line: "iPhone, since yesterday", thisOne: true });
  });

  it("calls a kind it doesn't know another device, and one that never said", () => {
    // A newer server may name a kind this app has never heard of.
    const newer = JSON.parse(JSON.stringify(signIn("a", "other", at(10, 3), at(12, 15))).replace('"other"', '"hologram"'));
    const rows = signInRows([newer, signIn("b", "other", at(10, 4), at(12, 15)), signIn("c", null, at(10, 5), at(12, 15)), signIn("d", null, at(10, 6), NOW, true)], NOW, false);
    expect(rows.map((row) => row.title)).toEqual(["Another device", "Another device", "Another device", "This computer"]);
    expect(rows[3]?.line).toBe("Signed in on October 6");
  });

  it("tells two of one kind apart when their dates read the same", () => {
    const rows = signInRows(
      [signIn("a", "windows", at(10, 3, 9, 5), at(12, 15)), signIn("b", "windows", at(10, 3, 21, 40), at(12, 15)), signIn("c", "mac", at(10, 3), at(12, 15))],
      NOW,
      false,
    );
    expect(rows.map((row) => row.line.replace(/\s/g, " "))).toEqual([
      "Last used yesterday, signed in Oct 3, 2026, 9:05 AM",
      "Last used yesterday, signed in Oct 3, 2026, 9:40 PM",
      "Last used yesterday, signed in on October 3",
    ]);
  });
});

describe("askSignIns", () => {
  it("hands back the server's list", async () => {
    const signIns = [signIn("a", "mac", at(10, 3), NOW, true)];
    expect(await askSignIns({ mySignIns: async () => ({ sign_ins: signIns }) })).toEqual({ kind: "list", signIns });
  });

  it("takes a server without the list for one that needs an update, and nothing else", async () => {
    const asking = (error: unknown) => askSignIns({ mySignIns: async () => Promise.reject(error) });
    expect(await asking(refused(404, "NOT_FOUND", "no such endpoint"))).toEqual({ kind: "outdated" });
    expect(await asking(refused(500, "INTERNAL", "Something broke."))).toEqual({ kind: "problem", words: "Something broke." });
    expect(await asking(new TransportError("Couldn't reach the server."))).toEqual({ kind: "problem", words: "Couldn't reach the server." });
  });
});

describe("endSignIn", () => {
  it("is done when it's ended, by this or already", async () => {
    const asked: string[] = [];
    expect(await endSignIn({ endSignIn: async (id) => void asked.push(id) }, "a")).toBeNull();
    expect(asked).toEqual(["a"]);
    expect(await endSignIn({ endSignIn: async () => Promise.reject(refused(404, "NOT_FOUND", "That sign-in has already ended.")) }, "a")).toBeNull();
  });

  it("says what went wrong", async () => {
    expect(await endSignIn({ endSignIn: async () => Promise.reject(new TransportError("Couldn't reach the server.")) }, "a")).toBe("Couldn't reach the server.");
  });
});
