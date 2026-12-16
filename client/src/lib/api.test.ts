import { afterEach, describe, expect, it, vi } from "vitest";

import type { AuthResponse } from "../generated/AuthResponse";
import type { ErrorCode } from "../generated/ErrorCode";
import type { ErrorEnvelope } from "../generated/ErrorEnvelope";
import type { RefreshResponse } from "../generated/RefreshResponse";
import { ApiError, AuthedApi, BorrowedTokens, type Lent, PublicApi, TransportError } from "./api";
import { ANSWER_EVENT, askAboutLocalNetwork, resetLocalNetwork } from "./localNetwork";

const BASE_URL = "https://linger.example";
const FRESH: RefreshResponse = {
  access_token: "new-access",
  refresh_token: "new-refresh",
  expires_in: 900,
};

function refusal(status: number, code: ErrorCode): Response {
  const body: ErrorEnvelope = {
    error: { code, message: "Please try again.", retry_after_ms: null },
  };
  return Response.json(body, { status });
}

function client() {
  const onTokens = vi.fn();
  const onSignedOut = vi.fn();
  const api = new AuthedApi(
    BASE_URL,
    { accessToken: "old-access", refreshToken: "old-refresh", expiresAt: 0 },
    { onTokens, onSignedOut },
  );
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", fetcher);
  return { api, fetcher, onTokens, onSignedOut };
}

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); resetLocalNetwork(); });

describe("sign-in renewal", () => {
  it.each([
    { status: 500, code: "INTERNAL" },
    { status: 429, code: "RATE_LIMITED" },
  ] satisfies { status: number; code: ErrorCode }[])(
    "keeps the sign-in after $code and can renew on the next request",
    async ({ status, code }) => {
      const { api, fetcher, onTokens, onSignedOut } = client();
      fetcher
        .mockResolvedValueOnce(refusal(401, "UNAUTHENTICATED"))
        .mockResolvedValueOnce(refusal(status, code));

      await expect(api.dms()).rejects.toMatchObject({ status, code });
      expect(onSignedOut).not.toHaveBeenCalled();
      expect(onTokens).not.toHaveBeenCalled();
      expect(api.refreshToken).toBe("old-refresh");
      expect(fetcher).toHaveBeenCalledTimes(2);

      fetcher
        .mockResolvedValueOnce(refusal(401, "UNAUTHENTICATED"))
        .mockResolvedValueOnce(Response.json(FRESH))
        .mockResolvedValueOnce(Response.json([]));

      await expect(api.dms()).resolves.toEqual([]);
      expect(fetcher).toHaveBeenNthCalledWith(
        4,
        `${BASE_URL}/api/v1/auth/refresh`,
        expect.objectContaining({ body: JSON.stringify({ refresh_token: "old-refresh" }) }),
      );
      expect(fetcher).toHaveBeenLastCalledWith(
        `${BASE_URL}/api/v1/dms`,
        expect.objectContaining({
          headers: expect.objectContaining({ Authorization: "Bearer new-access" }),
        }),
      );
      expect(onTokens).toHaveBeenCalledOnce();
      expect(api.refreshToken).toBe("new-refresh");
      expect(onSignedOut).not.toHaveBeenCalled();
    },
  );

  it.each([
    { status: 401, code: "UNAUTHENTICATED" },
    { status: 403, code: "FORBIDDEN" },
  ] satisfies { status: number; code: ErrorCode }[])(
    "ends the sign-in when renewal is rejected with $code",
    async ({ status, code }) => {
      const { api, fetcher, onTokens, onSignedOut } = client();
      fetcher.mockResolvedValueOnce(refusal(status, code));

      await expect(api.accessToken()).rejects.toMatchObject({ status, code });
      expect(onSignedOut).toHaveBeenCalledExactlyOnceWith(
        "Your sign-in expired. Please sign in again.",
      );
      expect(onTokens).not.toHaveBeenCalled();
      expect(fetcher).toHaveBeenCalledOnce();
    },
  );

  it("keeps the sign-in when renewal cannot reach the server", async () => {
    const { api, fetcher, onTokens, onSignedOut } = client();
    fetcher.mockRejectedValueOnce(new TypeError("Network unavailable"));

    await expect(api.accessToken()).rejects.toBeInstanceOf(TransportError);
    expect(api.refreshToken).toBe("old-refresh");
    expect(onSignedOut).not.toHaveBeenCalled();
    expect(onTokens).not.toHaveBeenCalled();

    fetcher.mockResolvedValueOnce(Response.json(FRESH));
    await expect(api.accessToken()).resolves.toMatchObject({ token: "new-access" });
  });

  it("shares a failed renewal between callers and clears it for a later attempt", async () => {
    const { api, fetcher, onSignedOut } = client();
    let finish: (response: Response) => void = () => {
      throw new Error("The refresh request has not started");
    };
    fetcher.mockImplementationOnce(
      () => new Promise<Response>((resolve) => { finish = resolve; }),
    );

    const pending = Promise.allSettled([api.accessToken(), api.accessToken()]);
    expect(fetcher).toHaveBeenCalledOnce();
    finish(refusal(500, "INTERNAL"));
    const results = await pending;
    expect(results).toEqual([
      { status: "rejected", reason: expect.any(ApiError) },
      { status: "rejected", reason: expect.any(ApiError) },
    ]);
    expect(onSignedOut).not.toHaveBeenCalled();

    fetcher.mockResolvedValueOnce(Response.json(FRESH));
    await expect(api.accessToken()).resolves.toMatchObject({ token: "new-access" });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("does not end a sign-in or renew it for an ordinary forbidden operation", async () => {
    const { api, fetcher, onSignedOut } = client();
    fetcher.mockResolvedValueOnce(refusal(403, "FORBIDDEN"));

    await expect(api.invites()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(onSignedOut).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("retries a protected request only once after a successful renewal", async () => {
    const { api, fetcher, onTokens, onSignedOut } = client();
    fetcher
      .mockResolvedValueOnce(refusal(401, "UNAUTHENTICATED"))
      .mockResolvedValueOnce(Response.json(FRESH))
      .mockResolvedValueOnce(refusal(401, "UNAUTHENTICATED"));

    await expect(api.dms()).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(onTokens).toHaveBeenCalledOnce();
    expect(onSignedOut).not.toHaveBeenCalled();
  });
});

describe("a password change (#496)", () => {
  const CHANGED: AuthResponse = {
    access_token: "changed-access",
    refresh_token: "changed-refresh",
    expires_in: 900,
    user: {
      id: "u-matt",
      username: "matt",
      display_name: "Matt",
      is_host: true,
      is_cohost: false,
      style: { font_key: "inter", weight: 400, italic: false, fill: { kind: "solid", color: "azure" }, effect: "none", msg_font_key: null },
      status: null,
      entrance_sound: null,
      last_seen_at: null,
    },
  };
  const REQUEST = { current_password: "old-secret", new_password: "new-secret" };

  /** A request that waits to be answered, and the way to answer it. */
  function held() {
    let answer: (response: Response) => void = () => {
      throw new Error("the request has not started");
    };
    const response = new Promise<Response>((resolve) => { answer = resolve; });
    return { response, answer: (value: Response) => answer(value) };
  }

  function urls(fetcher: ReturnType<typeof vi.fn<typeof fetch>>): string[] {
    return fetcher.mock.calls.map(([input]) => String(input));
  }

  it("carries on with the pair the server hands back, and saves it", async () => {
    const { api, fetcher, onTokens, onSignedOut } = client();
    fetcher.mockResolvedValueOnce(Response.json(CHANGED)).mockResolvedValueOnce(Response.json([]));

    await expect(api.changePassword(REQUEST)).resolves.toBe(true);
    expect(api.refreshToken).toBe("changed-refresh");
    expect(onTokens).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ accessToken: "changed-access", refreshToken: "changed-refresh" }),
    );
    await api.dms();
    expect(fetcher).toHaveBeenLastCalledWith(
      `${BASE_URL}/api/v1/dms`,
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: "Bearer changed-access" }) }),
    );
    expect(onSignedOut).not.toHaveBeenCalled();
  });

  it("waits for the new pair rather than spend the refresh token the change just ended", async () => {
    const { api, fetcher, onSignedOut } = client();
    const patch = held();
    fetcher.mockReturnValueOnce(patch.response);

    const changing = api.changePassword(REQUEST);
    // The server has ended the old tokens, and the gateway asks for a new one
    // before the answer is back.
    const renewing = api.accessToken(true);
    await Promise.resolve();
    patch.answer(Response.json(CHANGED));

    await expect(changing).resolves.toBe(true);
    await expect(renewing).resolves.toMatchObject({ token: "changed-access" });
    expect(urls(fetcher)).toEqual([`${BASE_URL}/api/v1/me/password`]);
    expect(onSignedOut).not.toHaveBeenCalled();
  });

  it("keeps the change's pair when a renewal already on its way is refused for it", async () => {
    const { api, fetcher, onTokens, onSignedOut } = client();
    const refresh = held();
    const patch = held();
    fetcher.mockReturnValueOnce(refresh.response).mockReturnValueOnce(patch.response);

    const renewing = api.accessToken();
    const changing = api.changePassword(REQUEST);
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
    // The server took the change first, so the old refresh token is refused.
    refresh.answer(refusal(401, "UNAUTHENTICATED"));
    await Promise.resolve();
    patch.answer(Response.json(CHANGED));

    await expect(changing).resolves.toBe(true);
    await expect(renewing).resolves.toMatchObject({ token: "changed-access" });
    expect(onSignedOut).not.toHaveBeenCalled();
    expect(onTokens).toHaveBeenCalledOnce();
  });

  it("keeps the change's pair when a renewal on its way comes back after it", async () => {
    const { api, fetcher, onTokens } = client();
    const refresh = held();
    fetcher.mockReturnValueOnce(refresh.response).mockResolvedValueOnce(Response.json(CHANGED));

    const renewing = api.accessToken();
    await expect(api.changePassword(REQUEST)).resolves.toBe(true);
    // Rotated just before the change, and dead with it.
    refresh.answer(Response.json(FRESH));
    await expect(renewing).resolves.toMatchObject({ token: "changed-access" });
    expect(api.refreshToken).toBe("changed-refresh");
    expect(onTokens).toHaveBeenCalledOnce();
  });

  it("from an older server, which answers with nothing, keeps the tokens it had", async () => {
    const { api, fetcher, onTokens } = client();
    fetcher.mockResolvedValueOnce(new Response(null, { status: 204 }));

    await expect(api.changePassword(REQUEST)).resolves.toBe(false);
    expect(api.refreshToken).toBe("old-refresh");
    expect(onTokens).not.toHaveBeenCalled();
  });

  it("that fails leaves a renewal that waited for it to renew as usual", async () => {
    const { api, fetcher, onSignedOut } = client();
    const patch = held();
    fetcher.mockReturnValueOnce(patch.response).mockResolvedValueOnce(Response.json(FRESH));

    const changing = api.changePassword(REQUEST);
    const renewing = api.accessToken(true);
    await Promise.resolve();
    patch.answer(refusal(403, "FORBIDDEN"));

    await expect(changing).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(renewing).resolves.toMatchObject({ token: "new-access" });
    expect(urls(fetcher)).toEqual([`${BASE_URL}/api/v1/me/password`, `${BASE_URL}/api/v1/auth/refresh`]);
    expect(onSignedOut).not.toHaveBeenCalled();
  });
});

describe("invites (#246)", () => {
  it.each([
    { label: "Anyone", uses: null, sent: '"max_uses":null' },
    { label: "Five people", uses: 5, sent: '"max_uses":5' },
  ])("$label sends $sent", async ({ uses, sent }) => {
    const { api, fetcher } = client();
    fetcher.mockResolvedValueOnce(Response.json({
      code: "ABCD-EFGH", created_by: "u", expires_at: null, max_uses: uses, uses: 0, revoked_at: null, created_at: 0,
    }));
    await api.createInvite({ max_uses: uses, expires_in_hours: null });
    const [url, options] = fetcher.mock.calls[0] ?? [];
    expect(url).toBe(`${BASE_URL}/api/v1/invites`);
    // The server reads a missing max_uses as one use, and null as no limit.
    expect(String(options?.body)).toContain(sent);
  });
});

describe("request deadlines (#118)", () => {
  it("releases a stalled shared token refresh so knock and sending can recover", async () => {
    vi.useFakeTimers();
    const { api, fetcher, onSignedOut } = client();
    fetcher.mockImplementationOnce((_url, options) => new Promise((_resolve, reject) => {
      options?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    }));
    const pending = Promise.allSettled([api.accessToken(), api.accessToken()]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await pending).toEqual([
      { status: "rejected", reason: expect.objectContaining({ message: expect.stringContaining("did not confirm") }) },
      { status: "rejected", reason: expect.objectContaining({ message: expect.stringContaining("did not confirm") }) },
    ]);
    expect(onSignedOut).not.toHaveBeenCalled();
    fetcher.mockResolvedValueOnce(Response.json(FRESH));
    await expect(api.accessToken()).resolves.toMatchObject({ token: "new-access" });
  });

  it("also bounds a response body that stops after headers", async () => {
    vi.useFakeTimers();
    const { api, fetcher } = client();
    fetcher.mockImplementationOnce(async (_url, options) => new Response(new ReadableStream({
      start(controller) {
        options?.signal?.addEventListener("abort", () => controller.error(new DOMException("aborted", "AbortError")));
      },
    })));
    const result = Promise.allSettled([api.get("/rooms")]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await result).toEqual([{ status: "rejected", reason: expect.objectContaining({ message: expect.stringContaining("did not confirm") }) }]);
  });
});

describe("a server on the phone's own network (#842)", () => {
  /** A phone whose server is on its network, and that asks the person about it. */
  function askingPhone(answer: string) {
    const page = new EventTarget();
    askAboutLocalNetwork(async (_server, ask) => (ask ? "asking" : answer), page);
    return () => page.dispatchEvent(new CustomEvent(ANSWER_EVENT, { detail: answer }));
  }

  it("waits for the person's answer before the request's clock starts", async () => {
    vi.useFakeTimers();
    const say = askingPhone("granted");
    const { api, fetcher } = client();
    fetcher.mockResolvedValueOnce(Response.json([]));
    const rooms = api.get("/rooms");
    // A long look at the dialog: longer than any request may take.
    await vi.advanceTimersByTimeAsync(45_000);
    expect(fetcher).not.toHaveBeenCalled();
    say();
    await expect(rooms).resolves.toEqual([]);
  });

  it("after a no, a request that can't get through says what to allow", async () => {
    vi.useFakeTimers();
    const say = askingPhone("denied");
    const { api, fetcher } = client();
    // Android holds the connection back: it waits, and never fails by itself.
    fetcher.mockImplementation((_url, options) => new Promise((_resolve, reject) => {
      options?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    }));
    const rooms = Promise.allSettled([api.get("/rooms")]);
    await vi.advanceTimersByTimeAsync(0);
    say();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await rooms).toEqual([{ status: "rejected", reason: expect.objectContaining({ message: expect.stringContaining("Allow Nearby devices for Linger") }) }]);
    // And a server that answers, answers: the no changes only the words.
    fetcher.mockReset();
    fetcher.mockResolvedValueOnce(Response.json([]));
    await expect(api.get("/rooms")).resolves.toEqual([]);
    // Something answered, so nothing held it back: its own words stand.
    fetcher.mockResolvedValueOnce(new Response("<html>a router's page</html>", { status: 502 }));
    await expect(api.get("/rooms")).rejects.toThrow("not in Linger's format");
  });
});

describe("a borrowed sign-in (the Buddy list client's other windows)", () => {
  function borrower(lent: Lent = { token: "lent-1", expiresAt: Date.now() + 600_000 }) {
    const ask = vi.fn<(stale: string) => Promise<Lent>>();
    const source = new BorrowedTokens(lent, ask);
    const api = new AuthedApi(BASE_URL, source);
    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetcher);
    return { api, source, ask, fetcher };
  }

  function authorization(fetcher: ReturnType<typeof vi.fn<typeof fetch>>, call: number): string | null {
    const init = fetcher.mock.calls[call]?.[1];
    return new Headers(init?.headers).get("authorization");
  }

  it("asks the owner instead of spending a refresh token, and retries once with what it lends", async () => {
    const { api, ask, fetcher } = borrower();
    ask.mockResolvedValueOnce({ token: "lent-2", expiresAt: Date.now() + 600_000 });
    fetcher.mockResolvedValueOnce(refusal(401, "UNAUTHENTICATED")).mockResolvedValueOnce(Response.json([]));

    await expect(api.dms()).resolves.toEqual([]);
    expect(ask).toHaveBeenCalledExactlyOnceWith("lent-1");
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(authorization(fetcher, 0)).toBe("Bearer lent-1");
    expect(authorization(fetcher, 1)).toBe("Bearer lent-2");
    const urls = fetcher.mock.calls.map(([input]) => String(input));
    expect(urls.some((url) => url.includes("/auth/refresh"))).toBe(false);
  });

  it("shares one request to the owner between callers refused at the same time", async () => {
    const { api, ask, fetcher } = borrower();
    let answer: (lent: Lent) => void = () => undefined;
    ask.mockReturnValueOnce(new Promise<Lent>((resolve) => { answer = resolve; }));
    fetcher
      .mockResolvedValueOnce(refusal(401, "UNAUTHENTICATED"))
      .mockResolvedValueOnce(refusal(401, "UNAUTHENTICATED"))
      .mockImplementation(async () => Response.json([]));

    const both = Promise.all([api.dms(), api.dms()]);
    await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
    answer({ token: "lent-2", expiresAt: Date.now() + 600_000 });
    await expect(both).resolves.toEqual([[], []]);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("uses a token the owner lends after renewing, without asking", async () => {
    const { api, source, ask, fetcher } = borrower();
    source.lend({ token: "lent-9", expiresAt: Date.now() + 600_000 });
    fetcher.mockResolvedValueOnce(Response.json([]));

    await api.dms();
    expect(authorization(fetcher, 0)).toBe("Bearer lent-9");
    expect(ask).not.toHaveBeenCalled();
  });

  it("asks before handing out a token that is about to run out", async () => {
    const { api, ask } = borrower({ token: "lent-1", expiresAt: Date.now() + 5_000 });
    ask.mockResolvedValueOnce({ token: "lent-2", expiresAt: Date.now() + 600_000 });
    await expect(api.accessToken()).resolves.toMatchObject({ token: "lent-2" });
  });

  it("lets a later request ask again after the owner could not help", async () => {
    const { api, ask, fetcher } = borrower();
    ask.mockRejectedValueOnce(new Error("the owner window is gone"));
    fetcher.mockResolvedValueOnce(refusal(401, "UNAUTHENTICATED"));
    await expect(api.dms()).rejects.toThrow("the owner window is gone");

    ask.mockResolvedValueOnce({ token: "lent-2", expiresAt: Date.now() + 600_000 });
    fetcher.mockResolvedValueOnce(refusal(401, "UNAUTHENTICATED")).mockResolvedValueOnce(Response.json([]));
    await expect(api.dms()).resolves.toEqual([]);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("has no refresh token to spend, so it can't let another device in (#1086)", async () => {
    const { api } = borrower();
    await expect(api.answerDeviceLink("k7qfm2xd", true)).rejects.toThrow("a borrowed sign-in can't ask for another");
    expect(() => api.refreshToken).toThrow("a borrowed sign-in has no refresh token");
  });
});

describe("a refusal", () => {
  const JOIN = { invite_code: "ABCD", username: "callie", display_name: "Matt", password: "12345678" };
  const LOOKS_TAKEN = "Someone here already goes by a name that looks like that. Try something a little different.";

  it("carries a name that looks like somebody's here as its own code (#574)", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValueOnce(refusal(409, "DISPLAY_NAME_TAKEN")));
    await expect(new PublicApi(BASE_URL).register(JOIN)).rejects.toMatchObject({ status: 409, code: "DISPLAY_NAME_TAKEN" });
  });

  it("keeps the server's words under a code this app has never heard of, as an older app does with #574's", async () => {
    const newer = { error: { code: "SOMETHING_NEWER", message: LOOKS_TAKEN, retry_after_ms: null } };
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(newer, { status: 409 })));
    const caught: unknown = await new PublicApi(BASE_URL).register(JOIN).catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(ApiError);
    expect(caught).toMatchObject({ status: 409, code: "INTERNAL", message: LOOKS_TAKEN });
  });
});

// The iPhone's share window gets a sign-in of its own (#820), asked for with
// the app's refresh token, which isn't spent. Asking with a token a renewal
// has just spent would be a replay, which revokes the sign-in, so the two
// never overlap.
describe("a share window's sign-in", () => {
  /** A fetch that answers each path when the test says. */
  function routed() {
    const { api, fetcher, onTokens, onSignedOut } = client();
    // Each path's requests on their way, oldest first.
    const waiting = new Map<string, ((response: Response) => void)[]>();
    const asked: { path: string; body: unknown }[] = [];
    fetcher.mockImplementation((input, init) => {
      const path = new URL(String(input)).pathname.replace(/^\/api\/v1/, "");
      asked.push({ path, body: init?.body ? JSON.parse(String(init.body)) : null });
      return new Promise<Response>((answer) => waiting.set(path, [...(waiting.get(path) ?? []), answer]));
    });
    const answer = async (path: string, response: Response) => {
      await vi.waitFor(() => expect(waiting.get(path)?.length).toBeGreaterThan(0));
      waiting.get(path)?.shift()?.(response);
    };
    return { api, asked, answer, onTokens, onSignedOut };
  }

  it("asks with the refresh token as it is, and doesn't spend it", async () => {
    const { api, asked, answer, onTokens } = routed();
    const share = api.shareSignIn();
    await answer("/auth/share-sign-in", Response.json({ refresh_token: "share-1" }));
    await expect(share).resolves.toBe("share-1");
    expect(asked).toEqual([{ path: "/auth/share-sign-in", body: { refresh_token: "old-refresh" } }]);
    expect(api.refreshToken).toBe("old-refresh");
    expect(onTokens).not.toHaveBeenCalled();
  });

  it("waits for a renewal on its way, and asks with the token it brought", async () => {
    const { api, asked, answer } = routed();
    const me = api.me();
    await answer("/me", refusal(401, "UNAUTHENTICATED"));
    await vi.waitFor(() => expect(asked.map((one) => one.path)).toContain("/auth/refresh"));
    const share = api.shareSignIn();
    await new Promise((settle) => setTimeout(settle, 10));
    expect(asked.map((one) => one.path)).not.toContain("/auth/share-sign-in");
    await answer("/auth/refresh", Response.json(FRESH));
    await answer("/auth/share-sign-in", Response.json({ refresh_token: "share-1" }));
    await expect(share).resolves.toBe("share-1");
    expect(asked.find((one) => one.path === "/auth/share-sign-in")?.body).toEqual({ refresh_token: "new-refresh" });
    await answer("/me", Response.json({}));
    await me;
  });

  it("holds a renewal until an ask on its way is answered", async () => {
    const { api, asked, answer } = routed();
    const share = api.shareSignIn();
    await vi.waitFor(() => expect(asked.map((one) => one.path)).toContain("/auth/share-sign-in"));
    const me = api.me();
    await answer("/me", refusal(401, "UNAUTHENTICATED"));
    await new Promise((settle) => setTimeout(settle, 10));
    expect(asked.map((one) => one.path)).not.toContain("/auth/refresh");
    await answer("/auth/share-sign-in", Response.json({ refresh_token: "share-1" }));
    await share;
    await answer("/auth/refresh", Response.json(FRESH));
    expect(asked.find((one) => one.path === "/auth/refresh")?.body).toEqual({ refresh_token: "old-refresh" });
    await answer("/me", Response.json({}));
    await me;
  });

  it("asks one at a time, and a renewal waits for every ask on its way, not just the newest", async () => {
    const { api, asked, answer } = routed();
    const paths = () => asked.map((one) => one.path);
    const first = api.shareSignIn();
    await vi.waitFor(() => expect(paths()).toContain("/auth/share-sign-in"));
    const second = api.shareSignIn();
    const me = api.me();
    await answer("/me", refusal(401, "UNAUTHENTICATED"));
    await new Promise((settle) => setTimeout(settle, 10));
    // The second waits for the first. Sent together, the second could be
    // answered first, the renewal spend the token, and the first, arriving
    // with it, be taken for a replay that ends this sign-in (#822).
    expect(paths()).toEqual(["/auth/share-sign-in", "/me"]);
    await answer("/auth/share-sign-in", Response.json({ refresh_token: "share-1" }));
    await expect(first).resolves.toBe("share-1");
    await vi.waitFor(() => expect(paths()).toEqual(["/auth/share-sign-in", "/me", "/auth/share-sign-in"]));
    await new Promise((settle) => setTimeout(settle, 10));
    expect(paths()).not.toContain("/auth/refresh");
    await answer("/auth/share-sign-in", Response.json({ refresh_token: "share-2" }));
    await expect(second).resolves.toBe("share-2");
    await answer("/auth/refresh", Response.json(FRESH));
    expect(asked.filter((one) => one.path === "/auth/share-sign-in").map((one) => one.body)).toEqual([
      { refresh_token: "old-refresh" },
      { refresh_token: "old-refresh" },
    ]);
    await answer("/me", Response.json({}));
    await me;
  });

  it("an old server, which doesn't know it, says NOT_FOUND and the sign-in carries on", async () => {
    const { api, answer, onSignedOut } = routed();
    const share = api.shareSignIn();
    await answer("/auth/share-sign-in", refusal(404, "NOT_FOUND"));
    await expect(share).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(onSignedOut).not.toHaveBeenCalled();
  });

  // Letting a device in (#1086) proves itself with the same token, so it goes
  // through the same gate.
  it("a yes to another device waits for a renewal and goes with the new token, and a renewal waits for it", async () => {
    const { api, asked, answer } = routed();
    const paths = () => asked.map((one) => one.path);
    const none = () => new Response(null, { status: 204 });
    const me = api.me();
    await answer("/me", refusal(401, "UNAUTHENTICATED"));
    await vi.waitFor(() => expect(paths()).toContain("/auth/refresh"));
    const yes = api.answerDeviceLink("k7qfm2xd", true);
    await new Promise((settle) => setTimeout(settle, 10));
    expect(paths()).not.toContain("/auth/device-link/answer");
    await answer("/auth/refresh", Response.json(FRESH));
    await vi.waitFor(() => expect(paths()).toContain("/auth/device-link/answer"));
    expect(asked.find((one) => one.path === "/auth/device-link/answer")?.body).toEqual({ refresh_token: "new-refresh", code: "k7qfm2xd", allow: true });

    // Refused again while the yes is on its way: no renewal until it's answered.
    const again = api.serverInfo();
    await answer("/server", refusal(401, "UNAUTHENTICATED"));
    await new Promise((settle) => setTimeout(settle, 10));
    expect(paths().filter((path) => path === "/auth/refresh")).toHaveLength(1);
    await answer("/auth/device-link/answer", none());
    await yes;
    await answer("/auth/refresh", Response.json({ ...FRESH, refresh_token: "newer-refresh" }));
    expect(asked.filter((one) => one.path === "/auth/refresh").at(-1)?.body).toEqual({ refresh_token: "new-refresh" });
    await answer("/server", Response.json({}));
    await again;
    await answer("/me", Response.json({}));
    await me;
  });

  it("a no that couldn't be sent lets the next renewal go", async () => {
    const { api, asked, answer } = routed();
    const no = api.answerDeviceLink("k7qfm2xd", false);
    await answer("/auth/device-link/answer", refusal(409, "CONFLICT"));
    await expect(no).rejects.toMatchObject({ code: "CONFLICT" });
    const me = api.me();
    await answer("/me", refusal(401, "UNAUTHENTICATED"));
    await answer("/auth/refresh", Response.json(FRESH));
    await answer("/me", Response.json({}));
    await me;
    expect(asked.map((one) => one.path)).toEqual(["/auth/device-link/answer", "/me", "/auth/refresh", "/me"]);
  });
});
