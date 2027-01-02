import { describe, expect, it } from "vite-plus/test";

import {
  hostMatchesTrustedEntry,
  isPublicFaviconHost,
  parseTrustedHostEntry,
  reviewTrustedHostEntries,
  type TrustedHostEntry,
  trustedHostEntryCoversPublicAddresses,
} from "./hostClassification.ts";

describe("isPublicFaviconHost", () => {
  it("treats public hosts as public", () => {
    for (const host of [
      "github.com",
      "www.google.com",
      "t3.chat",
      "sub.domain.example.co.uk",
      "8.8.8.8",
      "1.1.1.1",
      "100.200.1.1",
      "172.32.0.1",
      "192.167.1.1",
      "11.0.0.1",
    ]) {
      expect(isPublicFaviconHost(host), host).toBe(true);
    }
  });

  it("detects private IPv4 ranges", () => {
    for (const host of [
      "0.0.0.0",
      "10.0.0.1",
      "10.255.255.255",
      "127.0.0.1",
      "192.168.1.10",
      "172.16.0.1",
      "172.31.255.255",
      "169.254.1.1",
    ]) {
      expect(isPublicFaviconHost(host), host).toBe(false);
    }
  });

  it("detects the Tailscale 100.64.0.0/10 range", () => {
    for (const host of ["100.64.0.1", "100.100.100.100", "100.126.17.15", "100.127.255.255"]) {
      expect(isPublicFaviconHost(host), host).toBe(false);
    }
    expect(isPublicFaviconHost("100.63.255.255")).toBe(true);
    expect(isPublicFaviconHost("100.128.0.1")).toBe(true);
  });

  it("detects private host names and suffixes", () => {
    for (const host of [
      "localhost",
      "air",
      "printer.local",
      "localhost.localdomain",
      "api.internal",
      "router.home.arpa",
      "home.arpa",
      "box.tailnet.ts.net",
      "AIR.TAILE8BEA7.TS.NET",
    ]) {
      expect(isPublicFaviconHost(host), host).toBe(false);
    }
  });
});

const trusted = (raw: string): TrustedHostEntry => {
  const parsed = parseTrustedHostEntry(raw);
  if ("error" in parsed) throw new Error(parsed.error);
  return parsed.entry;
};

describe("trusted host entries", () => {
  it("match the literal host of a URL", () => {
    const cases: ReadonlyArray<readonly [string, string, boolean]> = [
      ["10.20.0.0/16", "10.20.0.0", true],
      ["10.20.0.0/16", "10.20.255.255", true],
      ["10.20.0.0/16", "10.21.0.0", false],
      ["10.20.0.0/16", "10.19.255.255", false],
      ["10.20.30.40/16", "10.20.1.1", true],
      ["172.16.0.0/12", "172.31.255.255", true],
      ["172.16.0.0/12", "172.32.0.0", false],
      ["0.0.0.0/0", "8.8.8.8", true],
      ["10.20.30.40", "10.20.30.40", true],
      ["10.20.30.40", "10.20.30.41", false],
      ["10.20.30.40/32", "10.20.30.40", true],
      // A URL spells an IPv4-mapped host in hex; both spellings of the entry match it.
      ["10.20.0.0/16", new URL("http://[::ffff:10.20.1.2]/").hostname, true],
      ["::ffff:10.20.0.0/112", "10.20.1.2", true],
      ["fd00::/8", "[fd12:3456::1]", true],
      ["fd00::/8", "[fe80::1]", false],
      ["fe80::/10", "[febf::1]", true],
      ["fe80::/10", "[fec0::1]", false],
      ["2001:db8::/32", "[2001:db8:ffff::1]", true],
      ["2001:db8::1", "[2001:db8::1]", true],
      ["2001:db8::1", "[2001:db8::2]", false],
      ["::/0", "[2606:4700::1]", true],
      // IP ranges never match a name, whatever it resolves to.
      ["10.20.0.0/16", "devbox.lan", false],
      ["Devbox.LAN.", "devbox.lan", true],
      ["devbox.lan", "DEVBOX.LAN.", true],
      ["devbox.lan", "sub.devbox.lan", false],
      ["devbox.lan", "devbox.lan.evil.com", false],
      ["devbox", "devbox", true],
      ["devbox", "10.20.30.40", false],
      // Short and legacy IPv4 forms mean what a URL reads them as.
      ["10.20.0", "10.20.0.0", true],
      ["10.20.0", "10.20.0.1", false],
      ["10.20.0/24", "10.20.0.255", true],
      ["10.20", "10.0.0.20", true],
      ["0x0a.20.0.0/16", "10.20.4.5", true],
      ["10.20.0.0.", "10.20.0.0", true],
    ];
    for (const [entry, host, expected] of cases) {
      expect(hostMatchesTrustedEntry(host, trusted(entry)), `${entry} ~ ${host}`).toBe(expected);
    }
  });

  it("reject entries that are not an IP, a range, or a hostname", () => {
    for (const entry of [
      "",
      "  ",
      "10.20.0.0/33",
      "10.20.0.0/",
      "10.20.0.0/-1",
      "10.20.0.0/16/2",
      "256.1.1.1",
      "10.256.0.0",
      "10.20.0.0.0",
      "256.1.1.1/8",
      "devbox.10",
      "fd00::/129",
      "fd00:::1",
      "::ffff:10.0.0.0/64",
      "devbox.lan/24",
      "http://devbox.lan",
      "devbox.lan:3773",
      "*.lan",
      "bad_host-.lan",
    ]) {
      expect("error" in parseTrustedHostEntry(entry), JSON.stringify(entry)).toBe(true);
    }
  });

  it("say which address a short IPv4 entry stands for", () => {
    const text = ["10.20.0", "10.20.0/24", "10.20.0.0/16", "devbox"].join("\n");
    expect(reviewTrustedHostEntries(text)).toEqual({
      entries: ["10.20.0", "10.20.0/24", "10.20.0.0/16", "devbox"],
      errors: [],
      publicEntries: [],
      expanded: ["10.20.0 is read as 10.20.0.0.", "10.20.0/24 is read as 10.20.0.0/24."],
    });
  });

  it("flag entries that reach public addresses", () => {
    for (const [entry, expected] of [
      ["10.20.0.0/16", false],
      ["10.0.0.0/7", true],
      ["192.168.1.20", false],
      ["8.8.8.8", true],
      ["0.0.0.0/0", true],
      ["fd00::/8", false],
      ["fc00::/6", true],
      ["fe80::1", false],
      ["2001:db8::/32", true],
      ["devbox", false],
      ["devbox.lan", false],
      ["devbox.example.com", true],
    ] as const) {
      expect(trustedHostEntryCoversPublicAddresses(trusted(entry)), entry).toBe(expected);
    }
  });
});
