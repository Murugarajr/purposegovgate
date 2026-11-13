import canonicalize from 'canonicalize';

/**
 * Material Parameters (glossary, DES-D1): immutable business parameters plus the stable, resolved authorization
 * context. Raw credentials, tokens, Requester Session References, client timestamps, Correlation IDs, the Idempotency Key
 * and retry-variant transport metadata are NOT part of this object.
 */
export interface MaterialParams {
  agent: string;
  agentVersion: string;
  actionType: string;
  resource: string;
  resourceVersion: string;
  operation: string;
  fields: string[];
  declaredPurpose: string;
  environment: string;
  trusted: { integration: string; requesterAccount: string | null };
  params: Record<string, string>;
}

const nfc = (s: string) => s.normalize('NFC');

/** RFC 8785 canonical JSON of the normalized Material Parameters. Amounts are integer minor units written as strings. */
export function canonicalMaterialParams(m: MaterialParams): string {
  const params: Record<string, string> = {};
  for (const [k, v] of Object.entries(m.params)) {
    const key = nfc(k);
    params[key] = key.toLowerCase() === 'currency' ? nfc(v).toUpperCase() : nfc(v);
  }
  const normalized = {
    v: 1,
    agent: m.agent,
    agentVersion: nfc(m.agentVersion),
    actionType: m.actionType,
    resource: m.resource,
    resourceVersion: nfc(m.resourceVersion),
    operation: m.operation,
    fields: [...new Set(m.fields.map(nfc))].sort(),
    declaredPurpose: nfc(m.declaredPurpose),
    environment: m.environment,
    trusted: { integration: m.trusted.integration, requesterAccount: m.trusted.requesterAccount },
    params,
  };
  const out = canonicalize(normalized);
  if (typeof out !== 'string') throw new Error('canonicalization failed');
  return out;
}
