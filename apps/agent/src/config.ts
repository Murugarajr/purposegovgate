import { internalBaseUrl } from '@pgg/core';

/**
 * The Gateway base URL the agent calls: GATEWAY_URL (a full URL, the local form) or GATEWAY_HOSTPORT (host:port on a private network, sent as
 * plain HTTP). With GATEWAY_HOSTPORT present, any GATEWAY_URL, even an empty one, is refused. Without it, GATEWAY_URL is used exactly as before,
 * and with neither, the local server on SERVER_PORT (default 4000).
 */
export function gatewayBaseUrl(env: Readonly<Record<string, string | undefined>>): string {
  return internalBaseUrl(env, { urlVar: 'GATEWAY_URL', hostPortVar: 'GATEWAY_HOSTPORT', fallback: `http://127.0.0.1:${env.SERVER_PORT ?? '4000'}` });
}
