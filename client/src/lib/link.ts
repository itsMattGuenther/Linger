/**
 * Reading what someone pasted into the "server or invite link" box.
 *
 * There is one box because there is one thing a person has: a link a friend
 * sent them, or the address of a server they already have an account on. Making
 * them classify it first would be asking them to do the computer's job.
 *
 * Five shapes are understood, all of them anchored on a server origin:
 *
 *   https://linger.example/setup?token=…   the one-time first-run link the
 *                                          server prints to its console
 *   https://linger.example/invite/CODE     an invite (also accepts ?code=CODE)
 *   https://linger.example/sign-in/CODE    a sign-in link the host made for
 *                                          somebody who forgot their password
 *                                          (#581; also ?code=CODE)
 *   https://linger.example/add/CODE        the code another of your devices is
 *                                          showing, to sign this one in too
 *                                          (#1086; also ?code=CODE)
 *   linger.example                         just a server, for signing in
 */

export type PastedLink =
  | { kind: "setup"; baseUrl: string; token: string }
  | { kind: "invite"; baseUrl: string; code: string }
  | { kind: "signin"; baseUrl: string; code: string }
  | { kind: "add"; baseUrl: string; code: string }
  | { kind: "server"; baseUrl: string };

/**
 * A hostname as the URL parser leaves it: letters, digits, dots, dashes and
 * underscores (international names arrive as `xn--`), or a bracketed IPv6
 * address. Parsers differ on the rest, so the rest is refused.
 */
const HOST = /^(?:[a-z0-9_-]+(?:\.[a-z0-9_-]+)*|\[[0-9a-f:.]+\])$/i;

/** This computer, by name or address: the one place `http://` is kept. */
const LOOPBACK = /^(?:localhost|[a-z0-9-]+\.localhost|127(?:\.\d{1,3}){3}|\[::1\])$/i;

/**
 * Bare hostnames get `https://`, and so does `http://` to anywhere but this
 * computer (#208): the app only connects over https (the CSP in
 * `tauri.conf.json`), so a typed `http://` could never reach a server, and
 * failed as if the server were down. `http://localhost:8080` keeps its
 * scheme, for a server on your own machine.
 */
function toUrl(raw: string): URL | null {
  const text = raw.trim();
  // A link never has a space in it; a sentence does. Chromium (and so
  // WebView2) would otherwise read "not a link" as the host `not%20a%20link`.
  if (!text || /\s/.test(text)) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (!HOST.test(url.hostname)) return null;
    if (url.protocol === "http:" && !LOOPBACK.test(url.hostname)) url.protocol = "https:";
    return url;
  } catch {
    return null;
  }
}

/**
 * A code that adds a device as it was typed, plain: people are shown it in two
 * halves, `k7qf-m2xd`, and type it by hand, so its dash and capitals don't
 * count. Whether it's a good one is the server's to say.
 */
function plainCode(typed: string): string {
  return typed.replace(/-/g, "").toLowerCase();
}

/** A link that adds a device, as far as its code, and whatever was typed after that. No space before the code. */
const ADD_LINK = /^((?:[a-z][a-z0-9+.-]*:\/\/)?[^\s/]+\/add\/)(.+)$/is;
/** A whole code, plain. The letters are `DEVICE_LINK_ALPHABET`'s on the server. */
const WHOLE_CODE = /^[a-hjkmnp-z2-9]{8}$/;

/**
 * A link that adds a device is typed off another screen, where a space between
 * the code's halves is as good as the dash. Only a space inside the code goes:
 * one anywhere else is words around a link, and closing those up would make
 * them part of the server's address ("use treehouse.example/add/…") or of the
 * code. With its space left in, it isn't read as a link.
 */
function codeClosedUp(raw: string): string {
  const [, start, typed] = ADD_LINK.exec(raw.trim()) ?? [];
  if (start === undefined || typed === undefined) return raw;
  const code = typed.replace(/\s+/g, "");
  return WHOLE_CODE.test(plainCode(code)) ? start + code : raw;
}

export function parsePastedLink(raw: string): PastedLink | null {
  const url = toUrl(codeClosedUp(raw));
  if (!url) return null;

  const baseUrl = url.origin;
  const segments = url.pathname.split("/").filter((part) => part.length > 0);

  if (segments[0] === "setup") {
    const token = url.searchParams.get("token") ?? segments[1] ?? "";
    if (token) return { kind: "setup", baseUrl, token };
  }

  if (segments[0] === "invite") {
    const code = url.searchParams.get("code") ?? segments[1] ?? "";
    if (code) return { kind: "invite", baseUrl, code };
  }

  if (segments[0] === "sign-in") {
    const code = url.searchParams.get("code") ?? segments[1] ?? "";
    if (code) return { kind: "signin", baseUrl, code };
  }

  if (segments[0]?.toLowerCase() === "add") {
    const code = plainCode(url.searchParams.get("code") ?? segments[1] ?? "");
    if (code) return { kind: "add", baseUrl, code };
  }

  return { kind: "server", baseUrl };
}

/**
 * The link that adds another of your devices, for the square code and for
 * copying: the address this app signed in with, and the code as it is.
 */
export function addDeviceLink(baseUrl: string, code: string): string {
  return `${baseUrl}/add/${code}`;
}

/** The same for people to read and type: no `https://`, and the code in two halves. `start` and `code` apart, for a screen that shows the code bigger. */
export function addDeviceWords(baseUrl: string, code: string): { start: string; code: string } {
  return { start: `${signInAddress(baseUrl)}/add/`, code: `${code.slice(0, 4)}-${code.slice(4)}` };
}

/** What to show as the server's name before we've asked it: its hostname. */
export function hostOf(baseUrl: string): string {
  const url = toUrl(baseUrl);
  return url ? url.host : baseUrl;
}

/**
 * The address to type into the sign-in box on another device (#1059): the
 * host, with its port, for an `https://` server, and the whole origin for one
 * on this computer over plain `http://`, the only `http://` the box keeps
 * (#208). It comes from the address the app signed in with, so it's one
 * known to work, and pasted back it reads as the same server.
 */
export function signInAddress(baseUrl: string): string {
  const url = toUrl(baseUrl);
  if (!url) return baseUrl;
  return url.protocol === "http:" ? url.origin : url.host;
}

/**
 * Where else a server's address works, when that's less than everywhere
 * (#1059): `device` for one on this computer itself, which no other device
 * can reach, and `home` for one on a home network (a private address, or a
 * name under a suffix only a local network answers for), which works on the
 * same Wi-Fi and not on a phone away from home. Null for everything else, as
 * far as the address can tell. Addresses a VPN hands out (`100.64.0.0/10`,
 * and Tailscale's `fd7a:115c:a1e0::/48`, inside the private IPv6 range)
 * aren't home ones: they work wherever the VPN does. Nor are names of one
 * word, which a VPN's own names can be.
 */
export function addressReach(baseUrl: string): "device" | "home" | null {
  const url = toUrl(baseUrl);
  if (!url) return null;
  const host = url.hostname.toLowerCase();
  if (LOOPBACK.test(host)) return "device";
  const v4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    const home = a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
    return home ? "home" : null;
  }
  if (host.startsWith("[")) {
    if (host.startsWith("[fd7a:115c:a1e0:")) return null;
    // Unique local (fc00::/7) and link-local (fe80::/10) addresses: four
    // digits, since the parser drops leading zeros (`fd::1` is 00fd).
    return /^\[(?:f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):/.test(host) ? "home" : null;
  }
  return /\.(?:local|lan|home|home\.arpa)$/.test(host) ? "home" : null;
}
