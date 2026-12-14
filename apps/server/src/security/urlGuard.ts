export class UnsafeServerUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsafeServerUrlError';
  }
}

function parseIpv6Hextets(addr: string): number[] | null {
  const parts = addr.split('::');
  if (parts.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const tokens = side.split(':');
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i]!;
      if (tok.includes('.')) {
        if (i !== tokens.length - 1) return null;
        const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(tok);
        if (!ipv4) return null;
        const octs = ipv4.slice(1, 5).map(Number);
        if (octs.some((o) => o < 0 || o > 255)) return null;
        out.push((octs[0]! << 8) | octs[1]!);
        out.push((octs[2]! << 8) | octs[3]!);
      } else {
        if (!/^[0-9a-f]{1,4}$/i.test(tok)) return null;
        out.push(Number.parseInt(tok, 16));
      }
    }
    return out;
  };

  if (parts.length === 1) {
    const hextets = parseSide(parts[0]!);
    return hextets && hextets.length === 8 ? hextets : null;
  }

  const left = parseSide(parts[0]!);
  const right = parseSide(parts[1]!);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function isBlockedMetadataOrLinkLocalHost(rawHostname: string): boolean {
  let host = rawHostname.trim().toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1);
  }
  const zoneIdx = host.indexOf('%');
  if (zoneIdx !== -1) {
    host = host.slice(0, zoneIdx);
  }
  if (!host) return true;

  if (
    host === '0.0.0.0' ||
    host === 'metadata.google.internal' ||
    host.endsWith('.metadata.google.internal') ||
    host === 'metadata.goog'
  ) {
    return true;
  }

  // IPv4 (WHATWG URL normalizes octal/hex/decimal integer IPv4s to dotted quad)
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    return a === 169 && b === 254;
  }

  // IPv6 (handles ::, ::ffff:a9fe:..., fe80::/10, fd00:ec2::254, etc.)
  if (host.includes(':')) {
    const h = parseIpv6Hextets(host);
    if (!h) return true; // malformed IPv6 literal

    // Unspecified ::
    if (h.every((x) => x === 0)) return true;

    // Link-local fe80::/10
    if ((h[0]! & 0xffc0) === 0xfe80) return true;

    // AWS EC2 IPv6 metadata fd00:ec2::254
    if (
      h[0] === 0xfd00 &&
      h[1] === 0x0ec2 &&
      h[2] === 0 &&
      h[3] === 0 &&
      h[4] === 0 &&
      h[5] === 0 &&
      h[6] === 0 &&
      h[7] === 0x0254
    ) {
      return true;
    }

    // IPv4-mapped IPv6 ::ffff:0:0/96 -> check 169.254.0.0/16 and 0.0.0.0
    if (
      h[0] === 0 &&
      h[1] === 0 &&
      h[2] === 0 &&
      h[3] === 0 &&
      h[4] === 0 &&
      h[5] === 0xffff
    ) {
      const a = (h[6]! >> 8) & 0xff;
      const b = h[6]! & 0xff;
      if ((a === 169 && b === 254) || (h[6] === 0 && h[7] === 0)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Validates HTTP/HTTPS server URLs while blocking cloud metadata and link-local SSRF targets.
 * Explicitly keeps loopback (127.0.0.1, localhost, ::1) and private LAN IPs allowed.
 */
export function validateSafeServerUrl(rawUrl: string, label = 'server URL'): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(trimmed)) {
    throw new UnsafeServerUrlError(`Invalid ${label}: must start with http:// or https://`);
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new UnsafeServerUrlError(`Invalid ${label}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new UnsafeServerUrlError(`Invalid ${label}: unsupported protocol`);
  }
  if (!parsed.hostname || isBlockedMetadataOrLinkLocalHost(parsed.hostname)) {
    throw new UnsafeServerUrlError(`Blocked ${label}: link-local or cloud metadata host is not permitted`);
  }
  return trimmed;
}
