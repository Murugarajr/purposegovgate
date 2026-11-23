// Internal service addresses given as host:port (for example the value a hosting platform supplies for a service on its private network).
// Used for the server-to-agent hop (AGENT_HOSTPORT) and the agent-to-Gateway hop (GATEWAY_HOSTPORT). Plain functions, no I/O.

/** One DNS label: letters, digits and inner hyphens, at most 63 characters. An IPv4 address also matches (four numeric labels). */
const LABEL = '[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?';
const HOST_PORT = new RegExp(`^(${LABEL}(?:\\.${LABEL})*):([0-9]{1,5})$`);

export interface HostPort {
  host: string;
  port: number;
}

/**
 * Parses `host:port` strictly: no scheme, no path, no query, no credentials, no whitespace inside, no IPv6 literal, and a port from 1 to 65535.
 * The error names the variable and never repeats the value.
 */
export function parseHostPort(name: string, raw: string): HostPort {
  const m = HOST_PORT.exec(raw.trim());
  if (!m) throw new Error(`${name} must be host:port with no scheme, path, query or credentials (for example agent-internal:4100)`);
  const port = Number(m[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`${name} must name a port from 1 to 65535`);
  return { host: m[1]!, port };
}

const isSet = (v: string | undefined): v is string => v !== undefined && v.trim() !== '';

/**
 * The base URL of an internal HTTP hop, from either a full URL variable (the existing local form) or a host:port variable (turned into
 * `http://host:port`). Presence decides, not content:
 *   - host:port variable PRESENT: the URL variable must be ABSENT. A URL variable that is present at all, even empty or whitespace, is refused
 *     rather than resolved by precedence, so a stale or blanked value cannot win silently. An empty or whitespace host:port is refused too (a
 *     platform that could not resolve an address must not fall back to loopback unnoticed), and so is a malformed one.
 *   - host:port variable ABSENT: the URL variable is used exactly as before (including an empty value, passed through unchanged), or the
 *     fallback when the URL variable is absent.
 */
export function internalBaseUrl(
  env: Readonly<Record<string, string | undefined>>,
  opts: { urlVar: string; hostPortVar: string; fallback: string },
): string {
  const url = env[opts.urlVar];
  const hostPort = env[opts.hostPortVar];
  if (hostPort !== undefined) {
    if (url !== undefined) throw new Error(`set ${opts.urlVar} or ${opts.hostPortVar}, not both (a present ${opts.urlVar} counts even when it is empty)`);
    if (!isSet(hostPort)) throw new Error(`${opts.hostPortVar} is set but empty; give host:port or remove the variable`);
    const { host, port } = parseHostPort(opts.hostPortVar, hostPort);
    return `http://${host}:${port}`;
  }
  return url ?? opts.fallback;
}
