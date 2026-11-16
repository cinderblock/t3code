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

  it("detects private IPv6 addresses", () => {
    for (const host of ["::1", "[::1]", "fd00::1", "fc00::1", "fe80::1", "FD12:3456::1"]) {
      expect(isPublicFaviconHost(host), host).toBe(false);
    }
    expect(isPublicFaviconHost("2606:4700:4700::1111")).toBe(true);
  });

  it("detects IPv4-mapped IPv6 addresses in both spellings", () => {
    for (const host of [
      "::ffff:192.168.1.10",
      "::ffff:10.0.0.1",
      "::ffff:100.126.17.15",
      "[::ffff:192.168.1.10]",
      "::ffff:c0a8:010a",
      "::ffff:a00:1",
    ]) {
      expect(isPublicFaviconHost(host), host).toBe(false);
    }
    expect(isPublicFaviconHost("::ffff:8.8.8.8")).toBe(true);
    expect(isPublicFaviconHost("::ffff:808:808")).toBe(true);
  });

  it("ignores a trailing DNS root label", () => {
    for (const host of [
      "localhost.",
      "printer.local.",
      "api.internal.",
      "box.tailnet.ts.net.",
      "air.",
    ]) {
      expect(isPublicFaviconHost(host), host).toBe(false);
    }
    expect(isPublicFaviconHost("github.com.")).toBe(true);
  });

  it("detects names under .localhost", () => {
    for (const host of ["app.localhost", "api.app.localhost", "APP.LOCALHOST"]) {
      expect(isPublicFaviconHost(host), host).toBe(false);
    }
  });

  it("treats an empty host as private", () => {
    expect(isPublicFaviconHost("")).toBe(false);
    expect(isPublicFaviconHost("   ")).toBe(false);
  });

  it("rejects malformed IPv4 text as a public host", () => {
    expect(isPublicFaviconHost("10.0.0.999")).toBe(true);
    expect(isPublicFaviconHost("10.0.0")).toBe(true);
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
      ["10.100.0.0/16", "10.100.0.0", true],
      ["10.100.0.0/16", "10.100.255.255", true],
      ["10.100.0.0/16", "10.101.0.0", false],
      ["10.100.0.0/16", "10.99.255.255", false],
      ["10.100.122.213/16", "10.100.1.1", true],
      ["172.16.0.0/12", "172.31.255.255", true],
      ["172.16.0.0/12", "172.32.0.0", false],
      ["0.0.0.0/0", "8.8.8.8", true],
      ["10.100.122.213", "10.100.122.213", true],
      ["10.100.122.213", "10.100.122.214", false],
      ["10.100.122.213/32", "10.100.122.213", true],
      // A URL spells an IPv4-mapped host in hex; both spellings of the entry match it.
      ["10.100.0.0/16", new URL("http://[::ffff:10.100.1.2]/").hostname, true],
      ["::ffff:10.100.0.0/112", "10.100.1.2", true],
      ["fd00::/8", "[fd12:3456::1]", true],
      ["fd00::/8", "[fe80::1]", false],
      ["fe80::/10", "[febf::1]", true],
      ["fe80::/10", "[fec0::1]", false],
      ["2001:db8::/32", "[2001:db8:ffff::1]", true],
      ["2001:db8::1", "[2001:db8::1]", true],
      ["2001:db8::1", "[2001:db8::2]", false],
      ["::/0", "[2606:4700::1]", true],
      // IP ranges never match a name, whatever it resolves to.
      ["10.100.0.0/16", "quasar.lan", false],
      ["Quasar.LAN.", "quasar.lan", true],
      ["quasar.lan", "QUASAR.LAN.", true],
      ["quasar.lan", "noook.quasar.lan", false],
      ["quasar.lan", "quasar.lan.evil.com", false],
      ["quasar", "quasar", true],
      ["quasar", "10.100.122.213", false],
      // Short and legacy IPv4 forms mean what a URL reads them as.
      ["10.100.0", "10.100.0.0", true],
      ["10.100.0", "10.100.0.1", false],
      ["10.100.0/24", "10.100.0.255", true],
      ["10.100", "10.0.0.100", true],
      ["0x0a.100.0.0/16", "10.100.4.5", true],
      ["10.100.0.0.", "10.100.0.0", true],
    ];
    for (const [entry, host, expected] of cases) {
      expect(hostMatchesTrustedEntry(host, trusted(entry)), `${entry} ~ ${host}`).toBe(expected);
    }
  });

  it("reject entries that are not an IP, a range, or a hostname", () => {
    for (const entry of [
      "",
      "  ",
      "10.100.0.0/33",
      "10.100.0.0/",
      "10.100.0.0/-1",
      "10.100.0.0/16/2",
      "256.1.1.1",
      "10.256.0.0",
      "10.100.0.0.0",
      "256.1.1.1/8",
      "quasar.10",
      "fd00::/129",
      "fd00:::1",
      "::ffff:10.0.0.0/64",
      "quasar.lan/24",
      "http://quasar.lan",
      "quasar.lan:3773",
      "*.lan",
      "bad_host-.lan",
    ]) {
      expect("error" in parseTrustedHostEntry(entry), JSON.stringify(entry)).toBe(true);
    }
  });

  it("say which address a short IPv4 entry stands for", () => {
    const text = ["10.100.0", "10.100.0/24", "10.100.0.0/16", "quasar"].join("\n");
    expect(reviewTrustedHostEntries(text)).toEqual({
      entries: ["10.100.0", "10.100.0/24", "10.100.0.0/16", "quasar"],
      errors: [],
      publicEntries: [],
      expanded: ["10.100.0 is read as 10.100.0.0.", "10.100.0/24 is read as 10.100.0.0/24."],
    });
  });

  it("flag entries that reach public addresses", () => {
    for (const [entry, expected] of [
      ["10.100.0.0/16", false],
      ["10.0.0.0/7", true],
      ["192.168.1.20", false],
      ["8.8.8.8", true],
      ["0.0.0.0/0", true],
      ["fd00::/8", false],
      ["fc00::/6", true],
      ["fe80::1", false],
      ["2001:db8::/32", true],
      ["quasar", false],
      ["quasar.lan", false],
      ["quasar.example.com", true],
    ] as const) {
      expect(trustedHostEntryCoversPublicAddresses(trusted(entry)), entry).toBe(expected);
    }
  });
});
