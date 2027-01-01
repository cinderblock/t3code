export const normalizeHostname = (host: string): string => {
  const name = host.toLowerCase().replace(/^\[|\]$/g, "");
  // `/\.+$/` is quadratic on a long run of dots that doesn't end the host.
  let end = name.length;
  while (name[end - 1] === ".") end -= 1;
  return name.slice(0, end);
};

const parseIpv4Address = (host: string): readonly number[] | null => {
  const parts = normalizeHostname(host).split(".").map(Number);
  return parts.length === 4 &&
    parts.every((part) => Number.isInteger(part) && part >= 0 && part <= 255)
    ? parts
    : null;
};

const parseIpv4MappedIpv6Address = (host: string): readonly number[] | null => {
  const normalized = normalizeHostname(host);
  if (!normalized.startsWith("::ffff:")) return null;
  const suffix = normalized.slice("::ffff:".length);
  const dotted = parseIpv4Address(suffix);
  if (dotted) return dotted;
  const hextets = suffix.split(":");
  if (hextets.length !== 2 || hextets.some((part) => !/^[\da-f]{1,4}$/u.test(part))) return null;
  const high = Number.parseInt(hextets[0]!, 16);
  const low = Number.parseInt(hextets[1]!, 16);
  return [high >>> 8, high & 0xff, low >>> 8, low & 0xff];
};

const parseIpv6Address = (host: string): readonly number[] | null => {
  const normalized = normalizeHostname(host);
  if (!normalized.includes(":")) return null;
  const halves = normalized.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves[1] ? halves[1].split(":") : [];
  if ([...head, ...tail].some((part) => !/^[\da-f]{1,4}$/u.test(part))) return null;
  const missing = 8 - head.length - tail.length;
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1)) return null;
  return [...head, ...Array.from({ length: missing }, () => "0"), ...tail].map((part) =>
    Number.parseInt(part, 16),
  );
};

/** Whether the first `prefixLength` bits agree, for addresses split into `partBits`-bit parts. */
const prefixMatches = (
  address: readonly number[],
  prefix: readonly number[],
  prefixLength: number,
  partBits: 8 | 16,
): boolean => {
  const fullParts = Math.floor(prefixLength / partBits);
  if (address.slice(0, fullParts).some((part, index) => part !== prefix[index])) return false;
  const remainingBits = prefixLength % partBits;
  if (remainingBits === 0) return true;
  const allOnes = (1 << partBits) - 1;
  const mask = (allOnes << (partBits - remainingBits)) & allOnes;
  return (address[fullParts]! & mask) === (prefix[fullParts]! & mask);
};

const ipv6PrefixMatches = (
  address: readonly number[],
  prefix: readonly number[],
  prefixLength: number,
): boolean => prefixMatches(address, prefix, prefixLength, 16);

const PRIVATE_IPV4_BLOCKS: ReadonlyArray<readonly [readonly number[], number]> = [
  [[0, 0, 0, 0], 8],
  [[10, 0, 0, 0], 8],
  [[127, 0, 0, 0], 8],
  [[100, 64, 0, 0], 10],
  [[172, 16, 0, 0], 12],
  [[192, 168, 0, 0], 16],
  [[169, 254, 0, 0], 16],
  [[198, 18, 0, 0], 15],
];

/** Unique local, link-local and loopback, as `isPrivateNetworkHost` counts IPv6 literals. */
const PRIVATE_IPV6_BLOCKS: ReadonlyArray<readonly [readonly number[], number]> = [
  [[0xfc00, 0, 0, 0, 0, 0, 0, 0], 7],
  [[0xfe80, 0, 0, 0, 0, 0, 0, 0], 10],
  [[0, 0, 0, 0, 0, 0, 0, 1], 128],
];

const isPrivateIpv4Address = (parts: readonly number[]): boolean =>
  PRIVATE_IPV4_BLOCKS.some(([block, length]) => prefixMatches(parts, block, length, 8));

const isSpecialPurposeIpv4Address = (parts: readonly number[]): boolean =>
  isPrivateIpv4Address(parts) ||
  parts[0]! >= 224 ||
  // Suppress the entire protocol-assignment block, including public .9/.10, to avoid disclosing special-purpose addresses.
  (parts[0] === 192 && parts[1] === 0 && parts[2] === 0) ||
  (parts[0] === 192 && parts[1] === 0 && parts[2] === 2) ||
  (parts[0] === 192 && parts[1] === 88 && parts[2] === 99) ||
  (parts[0] === 198 && parts[1] === 51 && parts[2] === 100) ||
  (parts[0] === 203 && parts[1] === 0 && parts[2] === 113);

export const isLocalLoopbackHost = (host: string): boolean => {
  const normalized = normalizeHostname(host);
  if (normalized === "localhost" || normalized === "::1") return true;
  return parseIpv4Address(normalized)?.[0] === 127;
};

/** MagicDNS or fd7a:115c:a1e0::/48 identifies Tailscale; shared 100.64.0.0/10 addresses alone do not. */
export const isTailnetHost = (host: string): boolean => {
  const normalized = normalizeHostname(host);
  if (normalized.endsWith(".ts.net")) return true;
  const ipv6 = parseIpv6Address(normalized);
  return ipv6 !== null && ipv6PrefixMatches(ipv6, [0xfd7a, 0x115c, 0xa1e0, 0, 0, 0, 0, 0], 48);
};

export const isSharedAddressSpaceHost = (host: string): boolean => {
  const parts = parseIpv4Address(host);
  return parts !== null && parts[0] === 100 && parts[1]! >= 64 && parts[1]! <= 127;
};

/** RFC 2544 198.18.0.0/15: proxy and VPN TUN adapters use it for fake-IP routing, so other devices cannot reach it. */
export const isBenchmarkingAddressHost = (host: string): boolean => {
  const parts = parseIpv4Address(host);
  return parts !== null && parts[0] === 198 && parts[1]! >= 18 && parts[1]! <= 19;
};

export const isPrivateNetworkHost = (host: string): boolean => {
  const normalized = normalizeHostname(host);
  if (
    normalized === "::" ||
    isLocalLoopbackHost(normalized) ||
    normalized.endsWith(".localhost") ||
    normalized.endsWith(".local") ||
    normalized === "home.arpa" ||
    normalized.endsWith(".home.arpa") ||
    (!normalized.includes(".") && !normalized.includes(":"))
  ) {
    return true;
  }
  if (normalized.endsWith(".ts.net")) return true;
  const parts = parseIpv4Address(normalized) ?? parseIpv4MappedIpv6Address(normalized);
  if (parts) return isPrivateIpv4Address(parts);
  const firstIpv6Token = normalized.split(":", 1)[0] ?? "";
  if (!normalized.includes(":") || !/^[\da-f]{1,4}$/u.test(firstIpv6Token)) return false;
  const firstIpv6Hextet = Number.parseInt(firstIpv6Token, 16);
  return (
    Number.isInteger(firstIpv6Hextet) &&
    ((firstIpv6Hextet & 0xfe00) === 0xfc00 || (firstIpv6Hextet & 0xffc0) === 0xfe80)
  );
};

// Includes private TLDs from RFC 6762 Appendix G.
const PRIVATE_FAVICON_TLDS = [
  ".alt",
  ".corp",
  ".example",
  ".home",
  ".internal",
  ".intranet",
  ".invalid",
  ".lan",
  ".localdomain",
  ".onion",
  ".private",
  ".test",
];
const INTERNAL_HOST_LABELS: ReadonlySet<string> = new Set(["corp", "internal", "intranet"]);

export const isPublicFaviconHost = (host: string): boolean => {
  // One trailing DNS dot is valid; repeated dots can conceal legacy numeric addresses.
  if (host.endsWith("..")) return false;
  const normalized = normalizeHostname(host);
  if (isPrivateNetworkHost(normalized)) return false;
  if (
    PRIVATE_FAVICON_TLDS.some(
      (suffix) => normalized === suffix.slice(1) || normalized.endsWith(suffix),
    )
  ) {
    return false;
  }
  // Public domains can contain internal service labels; keep them off third-party requests.
  if (normalized.split(".").some((label) => INTERNAL_HOST_LABELS.has(label))) return false;
  const ipv4 = parseIpv4Address(normalized) ?? parseIpv4MappedIpv6Address(normalized);
  if (ipv4) return !isSpecialPurposeIpv4Address(ipv4);
  if (!normalized.includes(":")) return true;
  const ipv6 = parseIpv6Address(normalized);
  if (!ipv6) return false;
  if (ipv6PrefixMatches(ipv6, [0x0064, 0xff9b, 0, 0, 0, 0, 0, 0], 96)) {
    const embeddedIpv4 = [ipv6[6]! >>> 8, ipv6[6]! & 0xff, ipv6[7]! >>> 8, ipv6[7]! & 0xff];
    return !isSpecialPurposeIpv4Address(embeddedIpv4);
  }
  const first = ipv6[0]!;
  if ((first & 0xe000) !== 0x2000) return false;
  if (ipv6PrefixMatches(ipv6, [0x2001, 0, 0, 0, 0, 0, 0, 0], 23)) {
    const publicProtocolAssignment =
      (ipv6[1] === 1 &&
        ipv6.slice(2, 7).every((part) => part === 0) &&
        [1, 2, 3].includes(ipv6[7]!)) ||
      ipv6PrefixMatches(ipv6, [0x2001, 3, 0, 0, 0, 0, 0, 0], 32) ||
      ipv6PrefixMatches(ipv6, [0x2001, 4, 0x0112, 0, 0, 0, 0, 0], 48) ||
      ipv6PrefixMatches(ipv6, [0x2001, 0x20, 0, 0, 0, 0, 0, 0], 28) ||
      ipv6PrefixMatches(ipv6, [0x2001, 0x30, 0, 0, 0, 0, 0, 0], 28);
    return publicProtocolAssignment;
  }
  if (ipv6PrefixMatches(ipv6, [0x2001, 0x0db8, 0, 0, 0, 0, 0, 0], 32)) return false;
  if (ipv6PrefixMatches(ipv6, [0x2002, 0, 0, 0, 0, 0, 0, 0], 16)) return false;
  if (first === 0x3fff && (ipv6[1]! & 0xf000) === 0) return false;
  return true;
};

/**
 * One entry of a user's trusted-address list: a CIDR range, a single IP, or an
 * exact hostname. It matches the literal host of a URL, never what a name
 * resolves to, so a DNS change cannot move trust to another address.
 */
export type TrustedHostEntry =
  | {
      readonly kind: "ipv4" | "ipv6";
      readonly network: readonly number[];
      readonly prefixLength: number;
    }
  | { readonly kind: "hostname"; readonly hostname: string };

const STRICT_IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/u;
const IPV4_LIKE = /^[\da-fx.]+$/u;
const HOSTNAME_LABEL = /^[a-z\d_](?:[a-z\d_-]{0,61}[a-z\d_])?$/u;

const parsePrefixLength = (text: string | undefined, max: number): number | null => {
  if (text === undefined) return max;
  if (!/^\d{1,3}$/u.test(text)) return null;
  const length = Number(text);
  return length <= max ? length : null;
};

/**
 * The dotted-quad a URL reads an IPv4 host as, short and legacy forms included
 * (`10.100.0` is `10.100.0.0`), so an entry means exactly what a link's host does.
 */
const urlIpv4Host = (host: string): string | null => {
  if (!IPV4_LIKE.test(host) || !/\d/u.test(host)) return null;
  try {
    const hostname = new URL(`http://${host}/`).hostname;
    return STRICT_IPV4.test(hostname) ? hostname : null;
  } catch {
    return null;
  }
};

export const parseTrustedHostEntry = (
  raw: string,
):
  | {
      readonly entry: TrustedHostEntry;
      /** Set when the entry is a short or legacy IPv4 form: the address it stands for. */
      readonly readsAs?: string;
    }
  | { readonly error: string } => {
  const text = raw.trim();
  if (text === "") return { error: "An entry is empty." };
  const [address = "", prefix, ...rest] = text.split("/");
  if (rest.length > 0) return { error: `"${text}" has more than one "/".` };
  const host = address.toLowerCase().replace(/^\[(.*)\]$/u, "$1");
  const invalidPrefix = (max: number) => ({
    error: `"${text}" needs a prefix length from 0 to ${max} after the "/".`,
  });

  const bareHost = host.replace(/\.$/u, "");
  const ipv4Host = STRICT_IPV4.test(bareHost) ? bareHost : urlIpv4Host(bareHost);
  const ipv4 = ipv4Host === null ? null : parseIpv4Address(ipv4Host);
  if (ipv4Host !== null && ipv4) {
    const prefixLength = parsePrefixLength(prefix, 32);
    if (prefixLength === null) return invalidPrefix(32);
    const entry: TrustedHostEntry = { kind: "ipv4", network: ipv4, prefixLength };
    if (ipv4Host === bareHost) return { entry };
    return { entry, readsAs: prefix === undefined ? ipv4Host : `${ipv4Host}/${prefixLength}` };
  }
  if (host.includes(":")) {
    // An IPv4-mapped entry trusts the IPv4 range itself, whichever way a URL spells it.
    const mapped = parseIpv4MappedIpv6Address(host);
    if (mapped) {
      const prefixLength = parsePrefixLength(prefix, 128);
      if (prefixLength === null || prefixLength < 96) {
        return { error: `"${text}" is an IPv4-mapped address; give a prefix from 96 to 128.` };
      }
      return { entry: { kind: "ipv4", network: mapped, prefixLength: prefixLength - 96 } };
    }
    const ipv6 = parseIpv6Address(host);
    if (!ipv6) return { error: `"${text}" is not a valid IPv6 address.` };
    const prefixLength = parsePrefixLength(prefix, 128);
    if (prefixLength === null) return invalidPrefix(128);
    return { entry: { kind: "ipv6", network: ipv6, prefixLength } };
  }

  const hostname = host.replace(/\.$/u, "");
  const labels = hostname.split(".");
  if (prefix !== undefined && labels.every((label) => /^\d+$/u.test(label))) {
    return { error: `"${text}" is not a valid IPv4 address.` };
  }
  if (prefix !== undefined) {
    return { error: `"${text}" is a hostname, which cannot take a "/" range.` };
  }
  // Browsers and Node read a numeric last label as an IPv4 address, never as this name.
  if (/^\d+$/u.test(labels.at(-1) ?? "")) {
    return { error: `"${text}" is not a valid IPv4 address.` };
  }
  if (hostname.length > 253 || !labels.every((label) => HOSTNAME_LABEL.test(label))) {
    return { error: `"${text}" is not an IP address, CIDR range, or hostname.` };
  }
  return { entry: { kind: "hostname", hostname } };
};

/** Whether a URL's literal host (as `URL.hostname` gives it) is covered by `entry`. */
export const hostMatchesTrustedEntry = (host: string, entry: TrustedHostEntry): boolean => {
  const normalized = normalizeHostname(host);
  switch (entry.kind) {
    case "hostname":
      return normalized === entry.hostname;
    case "ipv4": {
      const parts = parseIpv4Address(normalized) ?? parseIpv4MappedIpv6Address(normalized);
      return parts !== null && prefixMatches(parts, entry.network, entry.prefixLength, 8);
    }
    case "ipv6": {
      const parts = parseIpv6Address(normalized);
      return parts !== null && prefixMatches(parts, entry.network, entry.prefixLength, 16);
    }
  }
};

/** Whether trusting `entry` reaches beyond private networks to public addresses or names. */
export const trustedHostEntryCoversPublicAddresses = (entry: TrustedHostEntry): boolean => {
  switch (entry.kind) {
    case "hostname":
      return isPublicFaviconHost(entry.hostname);
    case "ipv4":
      return !PRIVATE_IPV4_BLOCKS.some(
        ([block, length]) =>
          entry.prefixLength >= length && prefixMatches(entry.network, block, length, 8),
      );
    case "ipv6":
      return !PRIVATE_IPV6_BLOCKS.some(
        ([block, length]) =>
          entry.prefixLength >= length && prefixMatches(entry.network, block, length, 16),
      );
  }
};

/** A trusted-address list as typed, one entry per line, checked the way the server will. */
export const reviewTrustedHostEntries = (text: string) => {
  const entries = text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const errors: string[] = [];
  const publicEntries: string[] = [];
  const expanded: string[] = [];
  for (const entry of entries) {
    const parsed = parseTrustedHostEntry(entry);
    if ("error" in parsed) {
      errors.push(parsed.error);
      continue;
    }
    if (parsed.readsAs !== undefined) expanded.push(`${entry} is read as ${parsed.readsAs}.`);
    if (trustedHostEntryCoversPublicAddresses(parsed.entry)) publicEntries.push(entry);
  }
  return { entries, errors, publicEntries, expanded };
};
export const isWildcardHost = (host: string | undefined): boolean =>
  host === "0.0.0.0" || host === "::" || host === "[::]";

/** Whether each machine that opens this URL host reaches itself, so it names a different service on each. */
export const isMachineLocalUrlHost = (host: string): boolean =>
  isLocalLoopbackHost(host) ||
  isWildcardHost(host) ||
  // Shared host classification leaves these out.
  /\.localhost\.*$|^\[::ffff:(?:127\.|7f[\da-f]{2}:)/i.test(host);

/** An unset, loopback, or wildcard bind host shares the port that `localhost` clients reach. */
export const listensOnLoopback = (host: string | undefined): boolean =>
  host === undefined || host === "" || isWildcardHost(host) || isLocalLoopbackHost(host);

export const formatHostForUrl = (host: string): string =>
  host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
