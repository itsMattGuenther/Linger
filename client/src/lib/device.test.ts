import { isTauri } from "@tauri-apps/api/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PublicApi } from "./api";
import { deviceKind, isIPhone, thisDeviceKind } from "./device";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: vi.fn(() => true) }));

const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";
const LINUX = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/60.5 Safari/605.1.15";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";
const IPAD = "Mozilla/5.0 (iPad; CPU OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";
const ANDROID = "Mozilla/5.0 (Linux; Android 16; Pixel 9 Pro Build/BP2A.250605.031; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/141.0.0.0 Mobile Safari/537.36";

afterEach(() => vi.unstubAllGlobals());

describe("isIPhone", () => {
  it("knows an iPhone's engine from Android's, so only an iPhone swipes back in the page (#697)", () => {
    // An iPhone's web view, and an iPad asking for a computer's page.
    expect(isIPhone(IPHONE, 5)).toBe(true);
    expect(isIPhone(IPAD, 5)).toBe(true);
    expect(isIPhone(MAC, 5)).toBe(true);
    // Android's web view has a Back of its own; a Mac has no touch screen.
    expect(isIPhone(ANDROID, 5)).toBe(false);
    expect(isIPhone(MAC, 0)).toBe(false);
    expect(isIPhone(WINDOWS, 10)).toBe(false);
  });
});

describe("deviceKind", () => {
  it("reads each engine Linger runs in", () => {
    expect(deviceKind(WINDOWS, 0)).toBe("windows");
    expect(deviceKind(MAC, 0)).toBe("mac");
    expect(deviceKind(LINUX, 0)).toBe("linux");
    expect(deviceKind(IPHONE, 5)).toBe("iphone");
    // Android's engine names Linux too.
    expect(deviceKind(ANDROID, 5)).toBe("android");
  });

  it("isn't fooled by a Windows computer's touch screen, or an iPad naming a Mac", () => {
    expect(deviceKind(WINDOWS, 10)).toBe("windows");
    expect(deviceKind(IPAD, 5)).toBe("iphone");
    expect(deviceKind(MAC, 5)).toBe("iphone");
  });

  it("is another device for anything else", () => {
    expect(deviceKind("Mozilla/5.0 (X11; FreeBSD amd64) AppleWebKit/605.1.15", 0)).toBe("other");
  });
});

describe("thisDeviceKind", () => {
  it("says nothing in a plain browser", () => {
    vi.mocked(isTauri).mockReturnValueOnce(false);
    expect(thisDeviceKind()).toEqual({});
  });

  it("goes with every way in, and with each renewal, so a sign-in from before has a name too", async () => {
    vi.stubGlobal("navigator", { userAgent: ANDROID, maxTouchPoints: 5 });
    const asked: [string, unknown][] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      asked.push([new URL(url).pathname, JSON.parse(String(init.body))]);
      return Response.json({});
    });
    const api = new PublicApi("https://linger.example");
    await api.login({ username: "matt", password: "p" });
    await api.register({ invite_code: "c", username: "matt", display_name: "Matt", password: "p" });
    await api.setup({ token: "t", server_name: "s", username: "matt", display_name: "Matt", password: "p" });
    await api.redeemSignInLink({ code: "c", new_password: "p" });
    await api.refresh({ refresh_token: "r" });
    expect(asked).toEqual([
      ["/api/v1/auth/login", { username: "matt", password: "p", device: "android" }],
      ["/api/v1/auth/register", { invite_code: "c", username: "matt", display_name: "Matt", password: "p", device: "android" }],
      ["/api/v1/setup", { token: "t", server_name: "s", username: "matt", display_name: "Matt", password: "p", device: "android" }],
      ["/api/v1/auth/sign-in-link", { code: "c", new_password: "p", device: "android" }],
      ["/api/v1/auth/refresh", { refresh_token: "r", device: "android" }],
    ]);
    // Asking for the share window's doesn't: the server copies its phone's.
    await api.shareSignIn({ refresh_token: "r" });
    expect(asked.at(-1)).toEqual(["/api/v1/auth/share-sign-in", { refresh_token: "r" }]);
  });
});
