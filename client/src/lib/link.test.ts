import { describe, expect, it } from "vitest";
import { addDeviceLink, addDeviceWords, addressReach, parsePastedLink, type PastedLink, signInAddress } from "./link";

describe("reading what was pasted into the sign-in box", () => {
  it("understands a server, an invite and a setup link", () => {
    expect(parsePastedLink("linger.example")).toEqual({ kind: "server", baseUrl: "https://linger.example" });
    expect(parsePastedLink("  http://localhost:8080 ")).toEqual({ kind: "server", baseUrl: "http://localhost:8080" });
    expect(parsePastedLink("http://[::1]:8080")).toEqual({ kind: "server", baseUrl: "http://[::1]:8080" });
    expect(parsePastedLink("https://linger.example/invite/AB-12")).toEqual({ kind: "invite", baseUrl: "https://linger.example", code: "AB-12" });
    expect(parsePastedLink("https://linger.example/invite?code=AB-12")).toEqual({ kind: "invite", baseUrl: "https://linger.example", code: "AB-12" });
    expect(parsePastedLink("https://linger.example/sign-in/abcd2345")).toEqual({ kind: "signin", baseUrl: "https://linger.example", code: "abcd2345" });
    expect(parsePastedLink("https://linger.example/sign-in?code=abcd2345")).toEqual({ kind: "signin", baseUrl: "https://linger.example", code: "abcd2345" });
    expect(parsePastedLink("https://linger.example/setup?token=t0k")).toEqual({ kind: "setup", baseUrl: "https://linger.example", token: "t0k" });
    expect(parsePastedLink("linger_box.lan:8080")).toEqual({ kind: "server", baseUrl: "https://linger_box.lan:8080" });
    // An international name, as the parser spells it.
    expect(parsePastedLink("bücher.example")).toEqual({ kind: "server", baseUrl: "https://xn--bcher-kva.example" });
  });

  it("reads http:// as https:// for anywhere but this computer, which the app couldn't reach otherwise (#208)", () => {
    expect(parsePastedLink("http://linger.example")).toEqual({ kind: "server", baseUrl: "https://linger.example" });
    expect(parsePastedLink("HTTP://linger.example:8443/")).toEqual({ kind: "server", baseUrl: "https://linger.example:8443" });
    expect(parsePastedLink("http://linger.example/invite/AB-12")).toEqual({ kind: "invite", baseUrl: "https://linger.example", code: "AB-12" });
    expect(parsePastedLink("http://192.168.1.20:8080")).toEqual({ kind: "server", baseUrl: "https://192.168.1.20:8080" });
    // This computer keeps http, for a server run on it.
    expect(parsePastedLink("http://127.0.0.1:8080")).toEqual({ kind: "server", baseUrl: "http://127.0.0.1:8080" });
    expect(parsePastedLink("http://linger.localhost:8080")).toEqual({ kind: "server", baseUrl: "http://linger.localhost:8080" });
    // A name that only starts like this computer's is somewhere else.
    expect(parsePastedLink("http://localhost.example")).toEqual({ kind: "server", baseUrl: "https://localhost.example" });
    expect(parsePastedLink("http://127.0.0.1.example")).toEqual({ kind: "server", baseUrl: "https://127.0.0.1.example" });
  });

  it("refuses a sentence, a different kind of link, and nothing", () => {
    expect(parsePastedLink("not a link")).toBeNull();
    expect(parsePastedLink("linger.example is the address")).toBeNull();
    expect(parsePastedLink("ftp://linger.example")).toBeNull();
    expect(parsePastedLink("   ")).toBeNull();
    expect(parsePastedLink("https://")).toBeNull();
    // Hosts one parser lets through and another doesn't.
    expect(parsePastedLink("linger!.example")).toBeNull();
    expect(parsePastedLink("https://a$b.example/invite/X")).toBeNull();
  });
});

describe("a link that adds one of your devices (#1086)", () => {
  const code = "k7qfm2xd";
  const read: PastedLink = { kind: "add", baseUrl: "https://treehouse.example", code };

  it("is read however it was typed: dash, capitals, spaces and https:// or none", () => {
    for (const typed of [
      "https://treehouse.example/add/k7qfm2xd",
      "treehouse.example/add/k7qf-m2xd",
      "Treehouse.example/Add/K7QF-M2XD",
      " treehouse.example/add/k7qf m2xd ",
      "https://treehouse.example/add/k7qf -\n m2xd",
      "treehouse.example/add/k7qf-m2xd/",
      "https://treehouse.example/add?code=k7qf-m2xd",
    ]) {
      expect(parsePastedLink(typed), typed).toEqual(read);
    }
  });

  it("with words around it isn't read at all, so no part of them joins the address or the code", () => {
    for (const typed of [
      "use treehouse.example/add/k7qf-m2xd",
      "use https://treehouse.example/add/k7qf-m2xd",
      "treehouse .example/add/k7qf-m2xd",
      "treehouse.example /add/k7qf-m2xd",
      "treehouse.example/add/k7qf-m2xd thanks",
      "treehouse.example/add/k7qf-m2xd or treehouse.example/add/p4rt-w8hn",
      "go to\ntreehouse.example/add/k7qf-m2xd",
    ]) {
      expect(parsePastedLink(typed), typed).toBeNull();
    }
  });

  it("without its code is just the server, and what isn't a link still isn't", () => {
    expect(parsePastedLink("treehouse.example/add")).toEqual({ kind: "server", baseUrl: "https://treehouse.example" });
    expect(parsePastedLink("treehouse.example/add/-")).toEqual({ kind: "server", baseUrl: "https://treehouse.example" });
    expect(parsePastedLink("add k7qf m2xd")).toBeNull();
  });

  it("shows and copies as a link that reads back the same", () => {
    for (const baseUrl of ["https://treehouse.example", "https://treehouse.example:8443", "https://192.168.1.20:8420", "https://[fd00::1]:8420"]) {
      const shown = addDeviceWords(baseUrl, code);
      expect(shown.code).toBe("k7qf-m2xd");
      expect(parsePastedLink(shown.start + shown.code)).toEqual({ kind: "add", baseUrl, code });
      expect(parsePastedLink(addDeviceLink(baseUrl, code))).toEqual({ kind: "add", baseUrl, code });
    }
  });

  it("goes to signing in on an app from before it, with the code unused", () => {
    // How 0.5.6 and everything before it reads a link once it has the address
    // (`git show v0.5.6:client/src/lib/link.ts`): three first words it knows,
    // and the server for anything else.
    const before = (raw: string): PastedLink["kind"] => {
      const [first] = new URL(raw).pathname.split("/").filter((part) => part.length > 0);
      return first === "setup" ? "setup" : first === "invite" ? "invite" : first === "sign-in" ? "signin" : "server";
    };
    expect(before(addDeviceLink("https://treehouse.example", code))).toBe("server");
  });
});

describe("the address to sign in with somewhere else (#1059)", () => {
  it("is the host, with its port, for an https server, and the whole origin for one on this computer", () => {
    expect(signInAddress("https://linger.example")).toBe("linger.example");
    expect(signInAddress("https://linger.example:8443")).toBe("linger.example:8443");
    expect(signInAddress("https://192.168.1.20:8420")).toBe("192.168.1.20:8420");
    expect(signInAddress("https://[fd00::1]:8420")).toBe("[fd00::1]:8420");
    expect(signInAddress("https://xn--bcher-kva.example")).toBe("xn--bcher-kva.example");
    expect(signInAddress("http://localhost:8080")).toBe("http://localhost:8080");
    expect(signInAddress("http://127.0.0.1:8420")).toBe("http://127.0.0.1:8420");
    expect(signInAddress("http://[::1]:8080")).toBe("http://[::1]:8080");
  });

  it("reads back as the same server when it's typed into the sign-in box", () => {
    for (const baseUrl of [
      "https://linger.example",
      "https://linger.example:8443",
      "https://192.168.1.20:8420",
      "https://[fd00::1]:8420",
      "https://linger_box.lan:8080",
      "https://xn--bcher-kva.example",
      "http://localhost:8080",
      "http://127.0.0.1:8420",
      "http://[::1]:8080",
    ]) {
      expect(parsePastedLink(signInAddress(baseUrl))).toEqual({ kind: "server", baseUrl });
    }
  });

  it("says when it works only on this device or on a home network", () => {
    expect(addressReach("http://localhost:8080")).toBe("device");
    expect(addressReach("http://127.0.0.1:8420")).toBe("device");
    expect(addressReach("http://[::1]:8080")).toBe("device");
    for (const home of [
      "https://192.168.1.20:8420",
      "https://10.0.0.5",
      "https://172.16.0.2",
      "https://172.31.255.1",
      "https://169.254.3.4",
      "https://[fd00::1]:8420",
      "https://[fe80::1]",
      "https://linger_box.lan:8080",
      "https://linger.local",
      "https://router.home",
      "https://linger.home.arpa",
    ]) {
      expect(addressReach(home), home).toBe("home");
    }
    for (const anywhere of [
      "https://linger.example",
      "https://chat.linger.im",
      "https://172.15.0.1",
      "https://172.32.0.1",
      "https://8.8.8.8",
      "https://100.101.102.103",
      // Tailscale's IPv6 addresses, inside the private range, work wherever the VPN does.
      "https://[fd7a:115c:a1e0::1234]:8420",
      "https://[fd7a:115c:a1e0:ab12:4843:cd96:6258:b240]",
      "https://[2001:db8::1]",
      "https://box.tail1234.ts.net",
      "https://localhost.example",
      // A cloud's or a container's own names, not anybody's Wi-Fi.
      "https://linger.c.project.internal",
      "https://host.docker.internal:8420",
      // One word could be a VPN's name for it.
      "https://linger-box:8420",
      // Leading zeros dropped: 00fd and 0fe8 aren't private.
      "https://[fd::1]",
      "https://[fe8::1]",
    ]) {
      expect(addressReach(anywhere), anywhere).toBeNull();
    }
  });
});
