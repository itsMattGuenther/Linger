/**
 * The typed HTTP client. Everything the frontend knows about the server goes
 * through here.
 *
 * Two rules from AGENTS shape this file. Every request and response type is
 * imported from `src/generated/` (ts-rs output from `linger-core`) — nothing on
 * the wire is described twice. And there is no `any` and no `as` cast across the
 * boundary: `send()` is the single place where an untyped response body becomes
 * a typed one, and it is one annotated assignment, not a cast.
 */
import type { AnswerDeviceLinkRequest } from "../generated/AnswerDeviceLinkRequest";
import type { Attachment } from "../generated/Attachment";
import type { AttachmentId } from "../generated/AttachmentId";
import type { AuthResponse } from "../generated/AuthResponse";
import type { ChangePasswordRequest } from "../generated/ChangePasswordRequest";
import type { ClaimDeviceLinkRequest } from "../generated/ClaimDeviceLinkRequest";
import type { DeleteAccountRequest } from "../generated/DeleteAccountRequest";
import type { DeleteRemovedRequest } from "../generated/DeleteRemovedRequest";
import type { CreateEmojiRequest } from "../generated/CreateEmojiRequest";
import type { CreateInviteRequest } from "../generated/CreateInviteRequest";
import type { CustomEmoji } from "../generated/CustomEmoji";
import type { DeviceLink } from "../generated/DeviceLink";
import type { DeviceLinkClaim } from "../generated/DeviceLinkClaim";
import type { DeviceLinkState } from "../generated/DeviceLinkState";
import type { DeviceLinkWait } from "../generated/DeviceLinkWait";
import type { EmojiId } from "../generated/EmojiId";
import type { RenameEmojiRequest } from "../generated/RenameEmojiRequest";
import type { CreateDmRequest } from "../generated/CreateDmRequest";
import type { CreateRoomRequest } from "../generated/CreateRoomRequest";
import type { ErrorBody } from "../generated/ErrorBody";
import type { ErrorCode } from "../generated/ErrorCode";
import type { ExportId } from "../generated/ExportId";
import type { ExportJob } from "../generated/ExportJob";
import type { ExportStarted } from "../generated/ExportStarted";
import type { Health } from "../generated/Health";
import type { Invite } from "../generated/Invite";
import type { InvitePreview } from "../generated/InvitePreview";
import type { KnockRequest } from "../generated/KnockRequest";
import type { CompletedPart } from "../generated/CompletedPart";
import type { CreateUploadRequest } from "../generated/CreateUploadRequest";
import type { LinkPreview } from "../generated/LinkPreview";
import type { Message } from "../generated/Message";
import type { LoginRequest } from "../generated/LoginRequest";
import type { MediaItem } from "../generated/MediaItem";
import type { MediaKind } from "../generated/MediaKind";
import type { RefreshRequest } from "../generated/RefreshRequest";
import type { ShareSignInResponse } from "../generated/ShareSignInResponse";
import type { CreatePollRequest } from "../generated/CreatePollRequest";
import type { RefreshResponse } from "../generated/RefreshResponse";
import type { RegisterRequest } from "../generated/RegisterRequest";
import type { Room } from "../generated/Room";
import type { RoomId } from "../generated/RoomId";
import type { SearchHit } from "../generated/SearchHit";
import type { ServerInfo } from "../generated/ServerInfo";
import type { SetupPreview } from "../generated/SetupPreview";
import type { SetupRequest } from "../generated/SetupRequest";
import type { SignInLink } from "../generated/SignInLink";
import type { SignInId } from "../generated/SignInId";
import type { SignInLinkMade } from "../generated/SignInLinkMade";
import type { SignIns } from "../generated/SignIns";
import type { SignInLinkPreview } from "../generated/SignInLinkPreview";
import type { UpdateMeRequest } from "../generated/UpdateMeRequest";
import type { UploadSlot } from "../generated/UploadSlot";
import type { UpdateRoomRequest } from "../generated/UpdateRoomRequest";
import type { UpdateServerRequest } from "../generated/UpdateServerRequest";
import type { VoteRequest } from "../generated/VoteRequest";
import type { UseSignInLinkRequest } from "../generated/UseSignInLinkRequest";
import type { User } from "../generated/User";
import type { UserId } from "../generated/UserId";
import type { WaitDeviceLinkRequest } from "../generated/WaitDeviceLinkRequest";
import { thisDeviceKind } from "./device";
import { reachLocal } from "./localNetwork";

/** Everything REST lives under this prefix (PROTOCOL §1). */
const API_PREFIX = "/api/v1";

/**
 * A refusal from the server, carrying the PROTOCOL §1 envelope. `message` is
 * written to be shown to a person, so screens display it directly.
 */
export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly retryAfterMs: number | null;

  constructor(status: number, body: ErrorBody) {
    super(body.message);
    this.name = "ApiError";
    this.code = body.code;
    this.status = status;
    this.retryAfterMs = body.retry_after_ms;
  }
}

/** The request never got an answer we could read: no network, wrong address, a
 *  proxy returning HTML. Distinct from `ApiError`, which is the server talking. */
export class TransportError extends Error {
  /** The HTTP status, when there was an answer at all: a server from before a route answers `405` with no body (#993). */
  readonly status: number | null;

  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = "TransportError";
    this.status = status;
  }
}

/**
 * A request that went out and was never answered within its deadline: it may
 * or may not have arrived (#118), so it is never reported as lost.
 */
export class UnconfirmedError extends TransportError {
  constructor(message: string) {
    super(message);
    this.name = "UnconfirmedError";
  }
}

/**
 * Nothing came back at all: the request never reached a server that
 * answered. Kept apart from an answer that wasn't Linger's, so only this is
 * put down to a phone holding the server back (#842).
 */
class NoAnswer extends TransportError {}

/**
 * Every error code the client recognises. This list exists so a code coming off
 * the network can be *checked* rather than assumed, which is what keeps this
 * file free of casts. The `satisfies` clause makes TypeScript fail the build if
 * this ever falls out of step with the generated `ErrorCode` union — verified by
 * deleting a key and watching `pnpm check` refuse it.
 */
const ERROR_CODES = {
  UNAUTHENTICATED: "UNAUTHENTICATED",
  FORBIDDEN: "FORBIDDEN",
  NOT_FOUND: "NOT_FOUND",
  RATE_LIMITED: "RATE_LIMITED",
  VALIDATION_FAILED: "VALIDATION_FAILED",
  INVITE_INVALID: "INVITE_INVALID",
  INVITE_EXPIRED: "INVITE_EXPIRED",
  QUOTA_EXCEEDED: "QUOTA_EXCEEDED",
  FILE_TOO_LARGE: "FILE_TOO_LARGE",
  UNSUPPORTED_MEDIA: "UNSUPPORTED_MEDIA",
  CONFLICT: "CONFLICT",
  INTERNAL: "INTERNAL",
  DISPLAY_NAME_TAKEN: "DISPLAY_NAME_TAKEN",
  DEVICE_LINK_INVALID: "DEVICE_LINK_INVALID",
  DEVICE_LINK_USED: "DEVICE_LINK_USED",
} as const satisfies Record<ErrorCode, ErrorCode>;

function toErrorCode(value: unknown): ErrorCode | null {
  for (const code of Object.values(ERROR_CODES)) if (code === value) return code;
  return null;
}

/** Read a property off a value of unknown shape without asserting anything. */
function field(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  const found: unknown = Reflect.get(value, key);
  return found;
}

/** Runtime shape check, because a 502 from a reverse proxy is not JSON at all. */
function asErrorBody(value: unknown): ErrorBody | null {
  const error = field(value, "error");
  const message = field(error, "message");
  if (typeof message !== "string") return null;
  // Codes are additive within v1, so a newer server may send one this build has
  // never heard of. Fall back to INTERNAL and keep the server's own wording —
  // the message is what the person reads.
  const code = toErrorCode(field(error, "code")) ?? "INTERNAL";
  const retry = field(error, "retry_after_ms");
  return {
    code,
    message,
    retry_after_ms: typeof retry === "number" ? retry : null,
  };
}

export interface RequestOptions {
  body?: unknown;
  accessToken?: string;
  signal?: AbortSignal;
}

async function send(
  baseUrl: string,
  method: string,
  path: string,
  options: RequestOptions,
): Promise<Response> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  if (options.accessToken) headers.Authorization = `Bearer ${options.accessToken}`;

  let response: Response;
  try {
    response = await fetch(`${baseUrl}${API_PREFIX}${path}`, {
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: options.signal,
    });
  } catch {
    throw new NoAnswer(
      `Couldn't reach ${baseUrl}. Check the address and that the server is running.`,
    );
  }

  if (response.ok) return response;

  const parsed: unknown = await response.json().catch(() => null);
  const body = asErrorBody(parsed);
  if (body) throw new ApiError(response.status, body);
  throw new TransportError(
    `${baseUrl} answered with ${response.status}, but not in Linger's format. Is that address a Linger server?`,
    response.status,
  );
}

/**
 * What a request to a server on the phone's own network says when the
 * person hasn't let Linger reach it there (#842, `localNetwork.ts`): it
 * never fails by itself, it only waits.
 */
const LOCAL_NETWORK_BLOCKED =
  "Your phone isn't letting Linger reach this server, which is on the same network as the phone. Allow Nearby devices for Linger in the phone's settings, then try again.";

/**
 * Bound response headers and bodies alike, so pending controls always
 * recover. A phone may first ask the person whether Linger may reach
 * `baseUrl` at all (`localNetwork.ts`), before the clock starts.
 */
async function withDeadline<T>(
  baseUrl: string,
  options: RequestOptions,
  request: (bounded: RequestOptions) => Promise<T>,
): Promise<T> {
  const reaching = reachLocal(baseUrl);
  const reach = typeof reaching === "string" ? reaching : await reaching;
  const controller = new AbortController();
  const cancel = (): void => controller.abort();
  if (options.signal?.aborted) cancel();
  options.signal?.addEventListener("abort", cancel, { once: true });
  let expired = false;
  const timer = setTimeout(() => { expired = true; controller.abort(); }, 30_000);
  try {
    return await request({ ...options, signal: controller.signal });
  } catch (error) {
    if (reach === "blocked" && error instanceof NoAnswer) throw new TransportError(LOCAL_NETWORK_BLOCKED);
    if (expired) throw new UnconfirmedError(
      "The server did not confirm the request. Check whether it arrived before trying again.",
    );
    throw error;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", cancel);
  }
}

async function requestJson<T>(
  baseUrl: string,
  method: string,
  path: string,
  options: RequestOptions = {},
): Promise<T> {
  return withDeadline(baseUrl, options, async (bounded) => {
  const response = await send(baseUrl, method, path, bounded);
  // The one place the wire becomes typed. `Response.json()` is untyped, and `T`
  // is always a ts-rs type generated from the server's own definition, so a
  // mismatch here is a server bug rather than a guess on our side.
  const parsed: T = await response.json();
  return parsed;
  });
}

async function requestVoid(
  baseUrl: string,
  method: string,
  path: string,
  options: RequestOptions = {},
): Promise<void> {
  await withDeadline(baseUrl, options, (bounded) => send(baseUrl, method, path, bounded));
}

/**
 * For an answer a newer server fills and an older one leaves empty (204): a
 * password change answers with a fresh sign-in from #496 on, and with nothing
 * before it.
 */
async function requestJsonOrNothing<T>(
  baseUrl: string,
  method: string,
  path: string,
  options: RequestOptions = {},
): Promise<T | null> {
  return withDeadline(baseUrl, options, async (bounded) => {
    const response = await send(baseUrl, method, path, bounded);
    if (response.status === 204) return null;
    // Typed as `requestJson` types it: `T` is a ts-rs type from the server.
    const parsed: T = await response.json();
    return parsed;
  });
}

/** What the media grid is asking for (PROTOCOL §6). */
export interface MediaQuery {
  kind?: MediaKind | null;
  author?: UserId | null;
  /** Unix ms, inclusive. */
  since?: number | null;
  until?: number | null;
  /** The last item's `cursor` from the previous page. Opaque. */
  before?: string | null;
  /** Only what would go next, "Leaving soon" (#583). A server from before ignores it. */
  leaving?: boolean;
  limit?: number;
  /**
   * This app knows boards (PROTOCOL §6, #987): only then are a board's files
   * and links in the answer. Sent when the server gave this session boards.
   */
  boards?: boolean;
}

/** Built here rather than in the panel so the query shape lives with the call. */
export function mediaQuery(query: MediaQuery): string {
  const parts = new URLSearchParams();
  if (query.kind) parts.set("kind", query.kind);
  if (query.author) parts.set("author", query.author);
  if (query.since !== null && query.since !== undefined) parts.set("since", String(query.since));
  if (query.until !== null && query.until !== undefined) parts.set("until", String(query.until));
  if (query.before) parts.set("before", query.before);
  if (query.leaving) parts.set("leaving", "true");
  if (query.limit !== undefined) parts.set("limit", String(query.limit));
  if (query.boards) parts.set("boards", "true");
  const text = parts.toString();
  return text === "" ? "" : `?${text}`;
}

/** What the search surface is asking for (PROTOCOL §6). */
export interface SearchRequest {
  /** Words, not a query language. Handed over exactly as typed. */
  q: string;
  room: RoomId | null;
  author: UserId | null;
  /** The last hit's `cursor` from the previous page. Opaque. */
  before?: string | null;
  limit?: number;
  /** This app knows boards (PROTOCOL §6, #987): only then is anything on a board a hit. */
  boards?: boolean;
}

/** Built here rather than in the panel, so the query shape lives with the call. */
export function searchQuery(query: SearchRequest): string {
  const parts = new URLSearchParams();
  parts.set("q", query.q);
  if (query.room) parts.set("room_id", query.room);
  if (query.author) parts.set("author_id", query.author);
  if (query.before) parts.set("before", query.before);
  if (query.limit !== undefined) parts.set("limit", String(query.limit));
  if (query.boards) parts.set("boards", "true");
  return `?${parts.toString()}`;
}

/**
 * `/health`'s `oldest_client` (#793), read from an answer as it came: a string
 * when it's there, null for anything else. Read field by field rather than
 * trusted, since a missing or odd answer must only ever mean "nothing said".
 */
export function oldestClientIn(said: unknown): string | null {
  if (typeof said !== "object" || said === null || !("oldest_client" in said)) return null;
  const oldest: unknown = said.oldest_client;
  return typeof oldest === "string" ? oldest : null;
}

/**
 * Calls that need no account: everything on the way *in* to a server.
 */
export class PublicApi {
  constructor(readonly baseUrl: string) {}

  /**
   * Cheap "is there a Linger server at this address" probe, and what it says
   * about apps (#793): the oldest app release it works with. Any 2xx is a
   * server there, as it always was; an answer without the field (a server
   * from before it), or one that can't be read, says nothing about apps.
   */
  async health(signal?: AbortSignal): Promise<{ oldestClient: string | null }> {
    const said = await withDeadline(this.baseUrl, { signal }, async (bounded) => {
      const response = await send(this.baseUrl, "GET", "/health", bounded);
      return response.status === 204 ? null : await response.json().catch(() => null);
    });
    return { oldestClient: oldestClientIn(said) };
  }

  /**
   * The same probe's answer: whether its database answers, and which release
   * the server runs, for telling a host it's behind (#314). Needs no sign-in.
   */
  healthReport(signal?: AbortSignal): Promise<Health> {
    return requestJson(this.baseUrl, "GET", "/health", { signal });
  }

  invitePreview(code: string): Promise<InvitePreview> {
    return requestJson(this.baseUrl, "GET", `/auth/invite/${encodeURIComponent(code)}`);
  }

  setupPreview(token: string): Promise<SetupPreview> {
    return requestJson(this.baseUrl, "GET", `/setup/${encodeURIComponent(token)}`);
  }

  /** Whose account a sign-in link is for, and who made it (#581). */
  signInLinkPreview(code: string): Promise<SignInLinkPreview> {
    return requestJson(this.baseUrl, "GET", `/auth/sign-in-link/${encodeURIComponent(code)}`);
  }

  /** Set a new password with a sign-in link, and sign in. Every other sign-in the account had ends. */
  redeemSignInLink(request: UseSignInLinkRequest): Promise<AuthResponse> {
    return requestJson(this.baseUrl, "POST", "/auth/sign-in-link", { body: { ...request, ...thisDeviceKind() } });
  }

  setup(request: SetupRequest): Promise<AuthResponse> {
    return requestJson(this.baseUrl, "POST", "/setup", { body: { ...request, ...thisDeviceKind() } });
  }

  login(request: LoginRequest): Promise<AuthResponse> {
    return requestJson(this.baseUrl, "POST", "/auth/login", { body: { ...request, ...thisDeviceKind() } });
  }

  register(request: RegisterRequest): Promise<AuthResponse> {
    return requestJson(this.baseUrl, "POST", "/auth/register", { body: { ...request, ...thisDeviceKind() } });
  }

  /** Renew a sign-in. Says what it's running on as signing in does, so one from before #1085 gets a name too. */
  refresh(request: RefreshRequest): Promise<RefreshResponse> {
    return requestJson(this.baseUrl, "POST", "/auth/refresh", { body: { ...request, ...thisDeviceKind() } });
  }

  /** A sign-in of its own for the iPhone's share window (PROTOCOL §2, #820). The token asked with isn't spent. */
  shareSignIn(request: RefreshRequest): Promise<ShareSignInResponse> {
    return requestJson(this.baseUrl, "POST", "/auth/share-sign-in", { body: request });
  }

  /**
   * Use the code another of somebody's devices is showing (PROTOCOL §2,
   * #1086), with no sign-in yet. A code works for the first to use it, and
   * `ticket`, which this device makes, is how it's known for the same one when
   * it asks again after a reply that was lost.
   */
  claimDeviceLink(code: string, ticket: string): Promise<DeviceLinkClaim> {
    const body: ClaimDeviceLinkRequest = { code, ticket, device: thisDeviceKind().device ?? "other" };
    return requestJson(this.baseUrl, "POST", "/auth/device-link/claim", { body });
  }

  /** Whether that device has said yes. A yes brings this one's sign-in, and brings the same one if it's asked for again. */
  waitDeviceLink(ticket: string): Promise<DeviceLinkWait> {
    const body: WaitDeviceLinkRequest = { ticket };
    return requestJson(this.baseUrl, "POST", "/auth/device-link/wait", { body });
  }

  /** The yes or no to a device that used your code. The token asked with isn't spent. */
  answerDeviceLink(request: AnswerDeviceLinkRequest): Promise<void> {
    return requestVoid(this.baseUrl, "POST", "/auth/device-link/answer", { body: request });
  }

  logout(refreshToken: string): Promise<void> {
    const body: RefreshRequest = { refresh_token: refreshToken };
    return requestVoid(this.baseUrl, "POST", "/auth/logout", { body });
  }
}

export interface Tokens {
  accessToken: string;
  refreshToken: string;
  /** When the access token dies, in Unix milliseconds. */
  expiresAt: number;
}

/** Turn the server's `expires_in` (seconds) into a moment we can compare to. */
export function expiryOf(expiresIn: number): number {
  return Date.now() + expiresIn * 1000;
}

/**
 * Where an `AuthedApi` gets its access token, and how it gets a new one
 * (docs/design/architecture.md, "Tokens across windows").
 *
 * Two kinds exist. The window that owns a sign-in holds its refresh token and
 * renews by rotating it (`RotatingTokens`). Every other window of the Buddy
 * list client *borrows* (`BorrowedTokens`): it holds only an access token and
 * asks the owner when that runs out. Refresh tokens rotate and a spent one
 * revokes the whole sign-in (PROTOCOL §2), so exactly one party may ever
 * spend one; this seam is what keeps it that way across windows.
 */
export interface TokenSource {
  readonly accessToken: string;
  /** When the access token dies, in Unix milliseconds. */
  readonly expiresAt: number;
  /**
   * Get a working access token. One renewal at a time: every caller waits on
   * the same one. Rejects when it could not renew, and ends the sign-in only
   * when the server says the sign-in is over.
   */
  renew(): Promise<void>;
  /**
   * Carry on with the tokens `change` comes back with: a password change
   * ends every token this sign-in holds and hands back a new pair (#496).
   * Resolves with whether there was one; an older server sends none. Only
   * the owning source can, since only it holds a refresh token.
   */
  replace(change: () => Promise<Tokens | null>): Promise<boolean>;
  /** The refresh token, which only the owning source holds. */
  readonly refreshToken: string | null;
  /**
   * Ask the server something that takes the refresh token as proof and
   * doesn't spend it: a share window's sign-in (#820), or letting another of
   * your devices in (#1086). Only the owning source can.
   */
  prove?<T>(ask: (refreshToken: string) => Promise<T>): Promise<T>;
}

interface SignInHandlers {
  onTokens: (tokens: Tokens) => void;
  onSignedOut: (reason: string) => void;
}

/**
 * The owner's source: rotates the refresh token, one renewal in flight at a
 * time, and reports new tokens so they can be saved to the keyring.
 */
class RotatingTokens implements TokenSource {
  readonly #baseUrl: string;
  #tokens: Tokens;
  #refreshing: Promise<void> | null = null;
  /**
   * A password change under way (#496), settling with whether it brought a
   * new pair. The server ends this sign-in's tokens the moment it takes the
   * change, before the answer is back, so a token refused meanwhile is
   * expected: renewing then would spend a refresh token the server has just
   * revoked, which signs this device out.
   */
  #changing: Promise<boolean> | null = null;
  /**
   * Something being asked with the refresh token as it is (`prove`). A
   * renewal waits for it: spending that token meanwhile would make the ask a
   * replay, which revokes this sign-in. Asks go one at a time, so this, the
   * newest, settles after every one still out (#822).
   */
  #asking: Promise<unknown> | null = null;
  readonly #handlers: SignInHandlers;

  constructor(baseUrl: string, tokens: Tokens, handlers: SignInHandlers) {
    this.#baseUrl = baseUrl;
    this.#tokens = tokens;
    this.#handlers = handlers;
  }

  get accessToken(): string {
    return this.#tokens.accessToken;
  }

  get expiresAt(): number {
    return this.#tokens.expiresAt;
  }

  get refreshToken(): string {
    return this.#tokens.refreshToken;
  }

  renew(): Promise<void> {
    if (this.#refreshing) return this.#refreshing;
    // Wait for the change instead. Its pair is the renewal; without one (it
    // failed, or the server is older) renew as usual.
    const changing = this.#changing;
    if (changing) return changing.then((changed) => (changed ? undefined : this.#rotate()));
    return this.#rotate();
  }

  replace(change: () => Promise<Tokens | null>): Promise<boolean> {
    const changed = (async () => {
      const fresh = await change();
      if (fresh === null) return false;
      this.#tokens = fresh;
      this.#handlers.onTokens(fresh);
      return true;
    })();
    const settled = changed.catch(() => false);
    this.#changing = settled;
    void settled.then(() => {
      if (this.#changing === settled) this.#changing = null;
    });
    return changed;
  }

  prove<T>(ask: (refreshToken: string) => Promise<T>): Promise<T> {
    // Taken now, not once it's this ask's turn: a renewal that starts later
    // waits for this ask, so waiting for it here would wait forever.
    const before = this.#asking;
    const refreshing = this.#refreshing;
    const asked = (async () => {
      // After any ask still out (#822). Overlapping, the renewal would wait
      // only for the newest, and could spend the token an older one carries.
      await before;
      // Never with a token on its way to being spent or replaced.
      await refreshing?.catch(() => undefined);
      await this.#changing;
      return ask(this.#tokens.refreshToken);
    })();
    const settled = asked.catch(() => undefined);
    this.#asking = settled;
    void settled.then(() => {
      if (this.#asking === settled) this.#asking = null;
    });
    return asked;
  }

  #rotate(): Promise<void> {
    if (this.#refreshing) return this.#refreshing;
    const attempt = (async () => {
      // Something proving itself with this token: let it finish first (#820).
      // Only then: without one, a renewal starts at once, as it always has.
      if (this.#asking) await this.#asking;
      const previous = this.#tokens.refreshToken;
      try {
        const fresh = await new PublicApi(this.#baseUrl).refresh({
          refresh_token: previous,
        });
        // A password change landed while this was on its way (#496): its pair
        // is newer, and the one this brought dies with the change.
        if (this.#tokens.refreshToken !== previous) return;
        this.#tokens = {
          accessToken: fresh.access_token,
          refreshToken: fresh.refresh_token,
          expiresAt: expiryOf(fresh.expires_in),
        };
        this.#handlers.onTokens(this.#tokens);
      } catch (error) {
        // Refused because a password change ended the token it spent: the
        // sign-in goes on with the change's pair, once it's here.
        const changing = this.#changing;
        if (changing && (await changing)) return;
        if (this.#tokens.refreshToken !== previous) return;
        // A refused refresh is the end of this sign-in: the token expired, or
        // it was already spent and the family got revoked. Either way the only
        // way back is signing in again. A temporary server error or rate limit
        // says nothing about the token, just like a network failure. Keep the
        // sign-in so a later request can try again (also used by restoreOne).
        if (
          error instanceof ApiError &&
          (error.code === "UNAUTHENTICATED" || error.code === "FORBIDDEN")
        ) {
          this.#handlers.onSignedOut("Your sign-in expired. Please sign in again.");
        }
        throw error;
      } finally {
        this.#refreshing = null;
      }
    })();
    this.#refreshing = attempt;
    return attempt;
  }
}

/** An access token lent by the owner window, and until when it works. */
export interface Lent {
  token: string;
  expiresAt: number;
}

/**
 * A viewer window's source: an access token lent by the owner. It never
 * holds or spends a refresh token. When its token stops working it asks the
 * owner, saying which token failed, so an owner that has already renewed can
 * simply lend the newer one instead of renewing again.
 */
export class BorrowedTokens implements TokenSource {
  #lent: Lent;
  #asking: Promise<void> | null = null;
  readonly #ask: (stale: string) => Promise<Lent>;
  readonly refreshToken = null;

  constructor(lent: Lent, ask: (stale: string) => Promise<Lent>) {
    this.#lent = lent;
    this.#ask = ask;
  }

  get accessToken(): string {
    return this.#lent.token;
  }

  get expiresAt(): number {
    return this.#lent.expiresAt;
  }

  /** The owner renewed and sent the new token to every window. */
  lend(lent: Lent): void {
    this.#lent = lent;
  }

  replace(): Promise<boolean> {
    return Promise.reject(new Error("only the window that owns a sign-in can replace its tokens"));
  }

  renew(): Promise<void> {
    this.#asking ??= this.#ask(this.#lent.token)
      .then((lent) => this.lend(lent))
      .finally(() => {
        this.#asking = null;
      });
    return this.#asking;
  }
}

/**
 * A signed-in connection to one server.
 *
 * Access tokens last 15 minutes, so expiry during normal use is routine rather
 * than exceptional. When a call comes back `UNAUTHENTICATED` this renews the
 * token through its source and runs the call again, once. The source is what
 * makes renewal safe: the owning window rotates the refresh token one renewal
 * at a time, and every other window borrows (see `TokenSource`).
 */
export class AuthedApi {
  readonly baseUrl: string;
  readonly #source: TokenSource;

  constructor(baseUrl: string, tokens: Tokens, handlers: SignInHandlers);
  constructor(baseUrl: string, source: TokenSource);
  constructor(baseUrl: string, tokens: Tokens | TokenSource, handlers?: SignInHandlers) {
    this.baseUrl = baseUrl;
    if ("renew" in tokens) {
      this.#source = tokens;
    } else {
      if (!handlers) throw new Error("an owned sign-in needs its handlers");
      this.#source = new RotatingTokens(baseUrl, tokens, handlers);
    }
  }

  /**
   * A sign-in of its own for the iPhone's share window (#820): the first
   * refresh token of a new family. Only the owning window can ask.
   */
  async shareSignIn(): Promise<string> {
    const answer = await this.#prove((refresh_token) => new PublicApi(this.baseUrl).shareSignIn({ refresh_token }));
    return answer.refresh_token;
  }

  /**
   * Let the device that used this code in, or don't (#1086). Only the owning
   * window can: it takes the refresh token of the sign-in that made the code.
   */
  answerDeviceLink(code: string, allow: boolean): Promise<void> {
    return this.#prove((refresh_token) => new PublicApi(this.baseUrl).answerDeviceLink({ refresh_token, code, allow }));
  }

  #prove<T>(ask: (refreshToken: string) => Promise<T>): Promise<T> {
    if (!this.#source.prove) return Promise.reject(new Error("a borrowed sign-in can't ask for another"));
    return this.#source.prove(ask);
  }

  /** The refresh token, for signing out. Only the owning window has one. */
  get refreshToken(): string {
    const token = this.#source.refreshToken;
    if (token === null) throw new Error("a borrowed sign-in has no refresh token");
    return token;
  }

  /**
   * An access token good enough to hand to the gateway, renewed first if it
   * is about to expire. The gateway connection lives in the Tauri core and has
   * no refresh token of its own — on purpose, since two parties spending a
   * rotating refresh token revokes the family (PROTOCOL §2). This is the one
   * door it comes through.
   *
   * `force` is for the case where the server refused a token that had not
   * expired yet, which happens when a server comes back with new signing keys.
   */
  /**
   * The access token as it is right now, without renewing it: for handing to
   * a window that's opening when renewing can't be waited for. That window
   * asks again if it has stopped working.
   */
  heldToken(): { token: string; expiresAt: number } {
    return { token: this.#source.accessToken, expiresAt: this.#source.expiresAt };
  }

  async accessToken(force = false): Promise<{ token: string; expiresAt: number }> {
    const soon = Date.now() + 60_000;
    if (force || this.#source.expiresAt <= soon) await this.#source.renew();
    return { token: this.#source.accessToken, expiresAt: this.#source.expiresAt };
  }

  get<T>(path: string, signal?: AbortSignal): Promise<T> {
    return this.#withAuth((accessToken) =>
      requestJson<T>(this.baseUrl, "GET", path, { accessToken, signal }),
    );
  }

  post<T>(path: string, body?: unknown): Promise<T> {
    return this.#withAuth((accessToken) =>
      requestJson<T>(this.baseUrl, "POST", path, { accessToken, body }),
    );
  }

  patch<T>(path: string, body: unknown): Promise<T> {
    return this.#withAuth((accessToken) =>
      requestJson<T>(this.baseUrl, "PATCH", path, { accessToken, body }),
    );
  }

  /** For the endpoints that answer 204 and say nothing, like starring media. */
  put(path: string, body?: unknown): Promise<void> {
    return this.#withAuth((accessToken) =>
      requestVoid(this.baseUrl, "PUT", path, { accessToken, body }),
    );
  }

  /** The host takes somebody out of a room's voice (PROTOCOL §8, #423). */
  takeOutOfVoice(roomId: string, userId: string): Promise<void> {
    return this.#withAuth((accessToken) =>
      requestVoid(this.baseUrl, "DELETE", `/rooms/${encodeURIComponent(roomId)}/voice/${encodeURIComponent(userId)}`, { accessToken }),
    );
  }

  /**
   * One message, for its link (PROTOCOL §4, #993): the message as it is now,
   * or the server's 404 for one this person can't see, which reads exactly
   * like one that was never there. `boards` says this app knows boards
   * (PROTOCOL §4, #987): without it, a message on a board is answered as
   * one this person can't see.
   */
  message(id: string, boards = false): Promise<Message> {
    return this.get<Message>(`/messages/${encodeURIComponent(id)}${boards ? "?boards=true" : ""}`);
  }

  /** Pin a message, or take its pin off (PROTOCOL §4): the message as it is now. */
  pinMessage(id: string, pinned: boolean): Promise<Message> {
    const path = `/messages/${encodeURIComponent(id)}/pin`;
    return this.#withAuth((accessToken) => requestJson<Message>(this.baseUrl, pinned ? "POST" : "DELETE", path, { accessToken }));
  }

  /**
   * Leave a reaction on a message, or take yours back (PROTOCOL §4, #485).
   * `key` is one emoji, or `emoji:<id>` for one of the server's own; it goes
   * in the path escaped. What it changed comes back as `reaction.update`.
   */
  react(id: string, key: string, on: boolean): Promise<void> {
    const path = `/messages/${encodeURIComponent(id)}/reactions/${encodeURIComponent(key)}`;
    return this.#withAuth((accessToken) => requestVoid(this.baseUrl, on ? "PUT" : "DELETE", path, { accessToken }));
  }

  /** Ask a room a question (PROTOCOL §4, #474): the host or a co-host. The poll's message. */
  createPoll(roomId: RoomId, request: CreatePollRequest): Promise<Message> {
    return this.post<Message>(`/rooms/${encodeURIComponent(roomId)}/polls`, request);
  }

  /** Vote in a poll, change a vote, or take it back with none (#474): the poll as it is now. */
  vote(id: string, request: VoteRequest): Promise<Message> {
    const path = `/messages/${encodeURIComponent(id)}/vote`;
    return this.#withAuth((accessToken) => requestJson<Message>(this.baseUrl, "PUT", path, { accessToken, body: request }));
  }

  /** Close a poll you asked, before its time (#474): the poll as it ended. */
  closePoll(id: string): Promise<Message> {
    return this.post<Message>(`/messages/${encodeURIComponent(id)}/close`);
  }

  /** `body` is for the two routes that identify what to remove in JSON rather
   *  than in the path — removing a notify rule is one (PROTOCOL §5). */
  delete(path: string, body?: unknown): Promise<void> {
    return this.#withAuth((accessToken) =>
      requestVoid(this.baseUrl, "DELETE", path, { accessToken, body }),
    );
  }

  me(signal?: AbortSignal): Promise<User> {
    return this.get<User>("/me", signal);
  }

  updateMe(request: UpdateMeRequest): Promise<User> {
    return this.patch<User>("/me", request);
  }

  /**
   * Change the password (PROTOCOL §5). The server ends every sign-in the
   * account has, this one too, and from #496 on answers with a fresh pair,
   * which this sign-in carries on with. Resolves with whether it did: `false`
   * is an older server, after which the old refresh token is dead and the
   * caller signs in again with the new password.
   */
  changePassword(request: ChangePasswordRequest): Promise<boolean> {
    return this.#withAuth((accessToken) =>
      this.#source.replace(async () => {
        const answer = await requestJsonOrNothing<AuthResponse>(this.baseUrl, "PATCH", "/me/password", {
          accessToken,
          body: request,
        });
        if (answer === null) return null;
        return {
          accessToken: answer.access_token,
          refreshToken: answer.refresh_token,
          expiresAt: expiryOf(answer.expires_in),
        };
      }),
    );
  }

  /**
   * Delete your own account on this server (#650, SPEC §4.19): for good, at
   * once, after the password. `everything` takes what you wrote with it. The
   * server ends every sign-in this account had, so the caller signs out of
   * the server straight after.
   */
  deleteAccount(request: DeleteAccountRequest): Promise<void> {
    return this.#withAuth((accessToken) => requestVoid(this.baseUrl, "POST", "/me/delete", { accessToken, body: request }));
  }

  serverInfo(signal?: AbortSignal): Promise<ServerInfo> {
    return this.get<ServerInfo>("/server", signal);
  }

  // --- the host's endpoints (PROTOCOL §3 and §7) ---------------------------
  //
  // All of these answer FORBIDDEN for anybody but the host, which is the lock;
  // the client hides the controls rather than greying them out, which is the
  // product decision on top of it.

  updateServer(request: UpdateServerRequest): Promise<ServerInfo> {
    return this.patch<ServerInfo>("/server", request);
  }

  createRoom(request: CreateRoomRequest): Promise<Room> {
    return this.post<Room>("/rooms", request);
  }

  /** A board (SPEC §4.21): made as a room is, by the host or a co-host, and
   *  renamed, moved and archived with the room calls below. */
  createBoard(request: CreateRoomRequest): Promise<Room> {
    return this.post<Room>("/boards", request);
  }

  updateRoom(id: RoomId, request: UpdateRoomRequest): Promise<Room> {
    return this.patch<Room>(`/rooms/${encodeURIComponent(id)}`, request);
  }

  /** The only delete this product has (SPEC §4.1): the room leaves the rail
   *  and everything in it is still there. */
  archiveRoom(id: RoomId): Promise<Room> {
    return this.post<Room>(`/rooms/${encodeURIComponent(id)}/archive`);
  }

  // --- DMs (SPEC §4.13, PROTOCOL §3.1) --------------------------------------

  /**
   * The DMs you are in. `ready` already carries them, so this is for a client
   * that wants them without a socket — nothing in the app calls it today, and
   * it is here because the endpoint exists and a half-mapped API is worse than
   * a mapped one.
   */
  dms(): Promise<Room[]> {
    return this.get<Room[]>("/dms");
  }

  /**
   * Open a DM with these people, or find the one that already exists.
   *
   * Create-*or-find*: asking twice for the same set of people gives the same
   * room, so this is safe to call from a button somebody might press twice.
   * `userIds` is everybody else, since you are always in it, or your own id
   * alone for your DM with yourself (PROTOCOL §3.1, #1129).
   */
  openDm(userIds: UserId[]): Promise<Room> {
    const request: CreateDmRequest = { user_ids: userIds };
    return this.post<Room>("/dms", request);
  }

  /**
   * Leave a group DM (#565, PROTOCOL §3.1). Nobody can put you back; the
   * server tells every window and device you have that it's gone
   * (`dm.remove`), so nothing here changes the store itself. A one-to-one DM
   * is refused: it's that friend's row in the list.
   */
  leaveDm(id: RoomId): Promise<void> {
    return this.#withAuth((accessToken) =>
      requestVoid(this.baseUrl, "POST", `/dms/${encodeURIComponent(id)}/leave`, {
        accessToken,
      }),
    );
  }

  /**
   * Everybody the host has removed (T-413). A separate call rather than a flag
   * on `GET /users`, because the roster is a list of people who are here and a
   * removed member is not one of them.
   */
  removedUsers(signal?: AbortSignal): Promise<User[]> {
    return this.get<User[]>("/users/removed", signal);
  }

  /** Take somebody off the server. The word is "remove", never kick or ban
   *  (SPEC §1) — and there is no ban, because there is nothing to ban by. */
  removeUser(id: UserId): Promise<void> {
    return this.#withAuth((accessToken) =>
      requestVoid(this.baseUrl, "POST", `/users/${encodeURIComponent(id)}/remove`, {
        accessToken,
      }),
    );
  }

  /** Let them back in. Not an undo: their old sign-ins and the invites they
   *  made stay dead, so they come back through the front door. */
  restoreUser(id: UserId): Promise<void> {
    return this.#withAuth((accessToken) =>
      requestVoid(this.baseUrl, "POST", `/users/${encodeURIComponent(id)}/restore`, {
        accessToken,
      }),
    );
  }

  /** The host deletes the account of somebody they removed (#650): the host
   *  only, and it can't be undone. */
  deleteRemovedUser(id: UserId, request: DeleteRemovedRequest): Promise<void> {
    return this.#withAuth((accessToken) =>
      requestVoid(this.baseUrl, "POST", `/users/${encodeURIComponent(id)}/delete`, {
        accessToken,
        body: request,
      }),
    );
  }

  /** The host makes a one-time sign-in link for somebody who forgot their
   *  password (#581). A new one cancels the last. The server refuses
   *  anybody but the host, co-hosts included. */
  makeSignInLink(id: UserId): Promise<SignInLink> {
    const path = `/users/${encodeURIComponent(id)}/sign-in-link`;
    return this.#withAuth((accessToken) => requestJson<SignInLink>(this.baseUrl, "POST", path, { accessToken }));
  }

  /** The sign-in links made for you, newest first: never their codes. */
  mySignInLinks(signal?: AbortSignal): Promise<SignInLinkMade[]> {
    return this.get<SignInLinkMade[]>("/me/sign-in-links", signal);
  }

  /** Where you're signed in on this server (PROTOCOL §5, #1085): this sign-in first, then the last used. */
  mySignIns(): Promise<SignIns> {
    return this.get<SignIns>("/me/sign-ins");
  }

  /** Sign out one of your own sign-ins, at once (#1085). `NOT_FOUND` once it has ended. */
  endSignIn(id: SignInId): Promise<void> {
    return this.#withAuth((accessToken) => requestVoid(this.baseUrl, "DELETE", `/me/sign-ins/${encodeURIComponent(id)}`, { accessToken }));
  }

  /** A code that adds another of your devices, in place of this sign-in's last (PROTOCOL §2, #1086). */
  makeDeviceLink(): Promise<DeviceLink> {
    return this.post<DeviceLink>("/me/device-link");
  }

  /** Where the newest code this sign-in made has got to. */
  deviceLink(): Promise<DeviceLinkState> {
    return this.get<DeviceLinkState>("/me/device-link");
  }

  /** Stop showing it: it works for nobody from now on. */
  stopDeviceLink(): Promise<void> {
    return this.#withAuth((accessToken) => requestVoid(this.baseUrl, "DELETE", "/me/device-link", { accessToken }));
  }

  /** The host makes somebody a co-host, or they stop being one (#424): the
   *  person as they are now. The server refuses anybody but the host. */
  setCohost(id: UserId, on: boolean): Promise<User> {
    const path = `/users/${encodeURIComponent(id)}/cohost`;
    return this.#withAuth((accessToken) => requestJson<User>(this.baseUrl, on ? "PUT" : "DELETE", path, { accessToken }));
  }

  // --- uploads and the media collection (PROTOCOL §6) -----------------------

  /** Reserve a slot. The bytes go straight at `slot.url`, never through here. */
  createUpload(request: CreateUploadRequest): Promise<UploadSlot> {
    return this.post<UploadSlot>("/uploads", request);
  }

  /** Say the bytes are all there. This is where the server looks at them. */
  completeUpload(id: string, parts: CompletedPart[] | null): Promise<Attachment> {
    return this.post<Attachment>(`/uploads/${encodeURIComponent(id)}/complete`, { parts });
  }

  /** Throw an upload away, finished or not. */
  cancelUpload(id: string): Promise<void> {
    return this.delete(`/uploads/${encodeURIComponent(id)}`);
  }

  /**
   * A page of the media collection. `before` is the previous page's last
   * `cursor`, handed back untouched — it is opaque and must not be built,
   * parsed or compared (PROTOCOL §6).
   */
  media(query: MediaQuery, signal?: AbortSignal): Promise<MediaItem[]> {
    return this.get<MediaItem[]>(`/media${mediaQuery(query)}`, signal);
  }

  starMedia(id: AttachmentId): Promise<void> {
    return this.put(`/media/${encodeURIComponent(id)}/star`);
  }

  unstarMedia(id: AttachmentId): Promise<void> {
    return this.delete(`/media/${encodeURIComponent(id)}/star`);
  }

  /**
   * A page of search results (SPEC §4.12, PROTOCOL §6).
   *
   * `q` goes over as typed. The server pulls the words out of it and looks for
   * all of them — there is no query language to build here, and quietly turning
   * somebody's typing into operators is the thing SPEC §4.12 refuses.
   *
   * Newest first, always. Paging is keyset: hand the last hit's `cursor` back
   * as `before`, untouched.
   */
  search(query: SearchRequest, signal?: AbortSignal): Promise<SearchHit[]> {
    return this.get<SearchHit[]>(`/search${searchQuery(query)}`, signal);
  }

  /**
   * Cards for the links about to be drawn. The server fetches them with its own
   * IP and hands the favicon back inline, so nothing here — and nothing in the
   * webview — ever touches the linked site (PROTOCOL §6).
   */
  linkPreviews(urls: string[]): Promise<LinkPreview[]> {
    return this.post<LinkPreview[]>("/links/preview", { urls });
  }

  /**
   * Ask the server for an archive of everything (SPEC §4.11, PROTOCOL §7).
   *
   * Any member, once an hour. A refusal is `RATE_LIMITED` carrying
   * `retryAfterMs`, which is a thing to say in words rather than an error to
   * show.
   */
  startExport(): Promise<ExportStarted> {
    return this.post<ExportStarted>("/export", {});
  }

  /** How far along that archive is, and where to get it once it exists. */
  exportJob(jobId: ExportId, signal?: AbortSignal): Promise<ExportJob> {
    return this.get<ExportJob>(`/export/${encodeURIComponent(jobId)}`, signal);
  }

  /**
   * Nudge one person (SPEC §4.9, PROTOCOL §7).
   *
   * Three an hour, per person you are knocking at, so a refusal is
   * `RATE_LIMITED` and means "you have already knocked at them" rather than
   * "the server is busy". Somebody who has been removed is `NOT_FOUND`.
   */
  knock(targetUserId: UserId): Promise<void> {
    return this.#withAuth((accessToken) =>
      requestVoid(this.baseUrl, "POST", "/knock", {
        accessToken,
        body: { target_user_id: targetUserId } satisfies KnockRequest,
      }),
    );
  }

  invites(signal?: AbortSignal): Promise<Invite[]> {
    return this.get<Invite[]>("/invites", signal);
  }

  createInvite(request: CreateInviteRequest): Promise<Invite> {
    return this.post<Invite>("/invites", request);
  }

  revokeInvite(code: string): Promise<void> {
    return this.delete(`/invites/${encodeURIComponent(code)}`);
  }

  /** The server's own emoji (#359, PROTOCOL §5). The gateway's `emoji.update` keeps them current. */
  emoji(signal?: AbortSignal): Promise<CustomEmoji[]> {
    return this.get<CustomEmoji[]>("/emoji", signal);
  }

  /** A finished upload of yours made into an emoji: the host or a co-host only. */
  createEmoji(request: CreateEmojiRequest): Promise<CustomEmoji> {
    return this.post<CustomEmoji>("/emoji", request);
  }

  renameEmoji(id: EmojiId, request: RenameEmojiRequest): Promise<CustomEmoji> {
    return this.patch<CustomEmoji>(`/emoji/${encodeURIComponent(id)}`, request);
  }

  removeEmoji(id: EmojiId): Promise<void> {
    return this.delete(`/emoji/${encodeURIComponent(id)}`);
  }

  async #withAuth<T>(call: (accessToken: string) => Promise<T>): Promise<T> {
    try {
      return await call(this.#source.accessToken);
    } catch (error) {
      if (!(error instanceof ApiError) || error.code !== "UNAUTHENTICATED") throw error;
      await this.#source.renew();
      return await call(this.#source.accessToken);
    }
  }
}
