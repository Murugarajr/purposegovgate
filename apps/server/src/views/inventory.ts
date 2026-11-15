import { OWNER_NOT_RECORDED, OWNER_ROLE_LABELS, RISK_TIER_LABEL, VERSION_NOT_RECORDED } from '@pgg/core';
import { sql } from 'kysely';
import type { Trx } from '../db/tx';
import { canSeeUseCase, type Visibility } from './visibility';
// The Recorded Inventory (R2.7, R2.9 to R2.11, R20.1). Registry sizes are small and bounded, so each table is read once (at most SOURCE_LIMIT rows) and filtered by the ONE
// visibility definition; the lists, the totals and the detail reads below all use that same filtered set, so no aggregate can disagree with the list it summarizes.
const SOURCE_LIMIT = 500;
export const LIST_LIMIT = 50;
export interface Person {
  id: string;
  name: string;
}
export interface UseCaseRef {
  id: string;
  name: string;
}
export interface InventoryList<T> {
  /** How many the viewer may see. Never a count of objects they may not. */
  total: number;
  items: T[];
  truncated: boolean;
}
export interface OwnerLine {
  role: string;
  roleLabel: string;
  person: Person | null;
}
export interface AgentItem {
  id: string;
  name: string;
  version: string;
  status: string;
  environment: string;
  useCase: UseCaseRef;
  owner: Person | null;
}
export interface UseCaseItem {
  id: string;
  name: string;
  status: string;
  version: number;
  riskTier: string;
  riskTierLabel: string;
  owners: OwnerLine[];
}
export interface AssetItem {
  id: string;
  type: 'DATASET' | 'TOOL' | 'MODEL' | 'INTEGRATION' | 'VENDOR';
  name: string;
  status: string;
  /** NULL when never recorded, with `versionLabel` carrying the honest words. */
  version: string | null;
  versionLabel: string;
  owner: Person | null;
  ownerLabel: string;
  /** R2.10: linked to no Use Case (a Vendor: provides no Asset linked to a Use Case). */
  unlinked: boolean;
  useCases: UseCaseRef[];
  classification?: string;
  operation?: string;
  riskLevel?: string;
  vendor?: Person | null;
  agent?: Person | null;
  /** Integrations only: how the record came to exist. An operator-seeded row has no recorded version, owner or registration (EX-1). */
  registeredVia?: 'APPLICATION' | 'OPERATOR_SEED';
}
export interface Inventory {
  agents: InventoryList<AgentItem>;
  useCases: InventoryList<UseCaseItem>;
  datasets: InventoryList<AssetItem>;
  tools: InventoryList<AssetItem>;
  models: InventoryList<AssetItem>;
  vendors: InventoryList<AssetItem>;
  integrations: InventoryList<AssetItem>;
}
interface Loaded {
  accounts: Map<string, string>;
  useCases: { id: string; name: string; status: string; version: number; risk_tier: string }[];
  owners: { use_case_id: string; role: string; account_id: string }[];
  agents: { id: string; name: string; version: string; status: string; environment: string; use_case_id: string; owner_account_id: string }[];
  links: { use_case_id: string; asset_type: string; asset_id: string }[];
  datasets: { id: string; name: string; version: string; status: string; classification: string; owner_account_id: string }[];
  tools: { id: string; name: string; version: string; status: string; operation: string; risk_level: string; owner_account_id: string; provider_vendor_id: string }[];
  models: { id: string; name: string; version: string; status: string; owner_account_id: string; vendor_id: string }[];
  vendors: { id: string; name: string; status: string; owner_account_id: string }[];
  integrations: { id: string; name: string; status: string; version: string | null; owner_account_id: string | null; registered_by: string | null; agent_id: string; vendor_id: string | null }[];
}
async function load(q: Trx): Promise<Loaded> {
  const rows = async <T,>(text: ReturnType<typeof sql<T>>) => (await text.execute(q)).rows;
  const [accts, useCases, owners, agents, links, datasets, tools, models, vendors, integrations] = await Promise.all([
    rows(sql<{ id: string; display_name: string }>`select id, display_name from accounts order by id limit ${SOURCE_LIMIT * 2}`),
    rows(sql<Loaded['useCases'][number]>`select id, name, status, version, risk_tier from use_cases order by name, id limit ${SOURCE_LIMIT}`),
    rows(sql<Loaded['owners'][number]>`select use_case_id, role, account_id from use_case_owners limit ${SOURCE_LIMIT * 4}`),
    rows(sql<Loaded['agents'][number]>`select id, name, version, status, environment, use_case_id, owner_account_id from agents order by name, id limit ${SOURCE_LIMIT}`),
    rows(sql<Loaded['links'][number]>`select use_case_id, asset_type, asset_id from use_case_assets limit ${SOURCE_LIMIT * 4}`),
    rows(sql<Loaded['datasets'][number]>`select id, name, version, status, classification, owner_account_id from datasets order by name, id limit ${SOURCE_LIMIT}`),
    rows(sql<Loaded['tools'][number]>`select id, name, version, status, operation, risk_level, owner_account_id, provider_vendor_id from tools order by name, id limit ${SOURCE_LIMIT}`),
    rows(sql<Loaded['models'][number]>`select id, name, version, status, owner_account_id, vendor_id from models order by name, id limit ${SOURCE_LIMIT}`),
    rows(sql<Loaded['vendors'][number]>`select id, name, status, owner_account_id from vendors order by name, id limit ${SOURCE_LIMIT}`),
    rows(sql<Loaded['integrations'][number]>`select id, name, status, version, owner_account_id, registered_by, agent_id, vendor_id from integrations order by name, id limit ${SOURCE_LIMIT}`),
  ]);
  return { accounts: new Map(accts.map((a) => [a.id, a.display_name])), useCases, owners, agents, links, datasets, tools, models, vendors, integrations };
}
const OWNER_ROLES = ['BUSINESS_OWNER', 'DATA_OWNER', 'SECURITY_OWNER', 'LEGAL_OWNER'] as const;
function page<T>(all: T[]): InventoryList<T> {
  return { total: all.length, items: all.slice(0, LIST_LIMIT), truncated: all.length > LIST_LIMIT };
}
/**
 * The inventory the viewer may see. Administrator, Reviewer and Auditor see every registered object, including those linked to no Use Case. A use-case owner sees only their
 * assigned Use Cases, their Agents, and the Assets linked to those Use Cases (and the Vendors that provide them). A plain Requester sees no inventory object.
 */
export async function readInventory(q: Trx, vis: Visibility): Promise<Inventory> {
  const d = await load(q);
  const person = (id: string | null): Person | null => (id ? { id, name: d.accounts.get(id) ?? 'unknown' } : null);
  const ucName = new Map(d.useCases.map((u) => [u.id, u.name]));
  const seesUc = (id: string) => canSeeUseCase(vis, id);
  const linkedTo = (type: string, id: string) => d.links.filter((l) => l.asset_type === type && l.asset_id === id).map((l) => l.use_case_id);
  const refs = (ids: string[]): UseCaseRef[] => ids.filter(seesUc).map((id) => ({ id, name: ucName.get(id) ?? 'unknown' }));
  const hasAnyView = vis.all || vis.ownedUseCases.length > 0;
  const empty = <T,>(): InventoryList<T> => ({ total: 0, items: [], truncated: false });
  if (!hasAnyView) {
    return { agents: empty(), useCases: empty(), datasets: empty(), tools: empty(), models: empty(), vendors: empty(), integrations: empty() };
  }
  const useCases = d.useCases.filter((u) => seesUc(u.id)).map<UseCaseItem>((u) => ({
    id: u.id, name: u.name, status: u.status, version: u.version, riskTier: u.risk_tier, riskTierLabel: RISK_TIER_LABEL,
    owners: OWNER_ROLES.map((role) => ({ role, roleLabel: OWNER_ROLE_LABELS[role]!, person: person(d.owners.find((o) => o.use_case_id === u.id && o.role === role)?.account_id ?? null) })),
  }));
  const agents = d.agents.filter((a) => seesUc(a.use_case_id)).map<AgentItem>((a) => ({
    id: a.id, name: a.name, version: a.version, status: a.status, environment: a.environment, useCase: { id: a.use_case_id, name: ucName.get(a.use_case_id) ?? 'unknown' }, owner: person(a.owner_account_id),
  }));
  const asset = <T extends { id: string; name: string; status: string; owner_account_id: string | null }>(
    type: AssetItem['type'], row: T, version: string | null, extra: Partial<AssetItem> = {},
  ): { item: AssetItem; linked: string[] } => {
    const all = type === 'VENDOR' ? [] : linkedTo(type, row.id);
    const item: AssetItem = {
      id: row.id, type, name: row.name, status: row.status, version, versionLabel: version ?? VERSION_NOT_RECORDED, owner: person(row.owner_account_id), ownerLabel: row.owner_account_id ? (d.accounts.get(row.owner_account_id) ?? 'unknown') : OWNER_NOT_RECORDED,
      unlinked: type === 'VENDOR' ? false : all.length === 0, useCases: refs(all), ...extra,
    };
    return { item, linked: all };
  };
  const visibleAsset = (linked: string[]) => vis.all || linked.some(seesUc);
  const datasets = d.datasets.map((r) => asset('DATASET', r, r.version, { classification: r.classification })).filter((x) => visibleAsset(x.linked)).map((x) => x.item);
  const tools = d.tools.map((r) => asset('TOOL', r, r.version, { operation: r.operation, riskLevel: r.risk_level })).filter((x) => visibleAsset(x.linked)).map((x) => x.item);
  const models = d.models.map((r) => asset('MODEL', r, r.version, { vendor: person(r.vendor_id) })).filter((x) => visibleAsset(x.linked)).map((x) => x.item);
  const agentUc = new Map(d.agents.map((a) => [a.id, a.use_case_id]));
  const integrationRows = d.integrations.map((r) => {
    const linked = linkedTo('INTEGRATION', r.id);
    const viaAgent = agentUc.get(r.agent_id);
    const ucs = viaAgent && !linked.includes(viaAgent) ? [...linked, viaAgent] : linked;
    const a = asset('INTEGRATION', r, r.version, { agent: { id: r.agent_id, name: d.agents.find((g) => g.id === r.agent_id)?.name ?? 'unknown' }, registeredVia: r.registered_by ? 'APPLICATION' : 'OPERATOR_SEED' });
    return { item: { ...a.item, useCases: refs(ucs) }, linked: ucs };
  });
  const integrations = integrationRows.filter((x) => visibleAsset(x.linked)).map((x) => x.item);
  // A Vendor is "unlinked" when it provides no Asset linked to a Use Case (R2.10). A use-case owner sees a Vendor only if it provides an Asset they can see.
  const providedBy = (vendorId: string) => [
    ...d.models.filter((m) => m.vendor_id === vendorId).map((m) => ({ type: 'MODEL', id: m.id })),
    ...d.tools.filter((t) => t.provider_vendor_id === vendorId).map((t) => ({ type: 'TOOL', id: t.id })),
    ...d.integrations.filter((i) => i.vendor_id === vendorId).map((i) => ({ type: 'INTEGRATION', id: i.id })),
  ];
  const vendors = d.vendors
    .map((v) => {
      const provided = providedBy(v.id);
      const linkedProvided = provided.filter((p) => d.links.some((l) => l.asset_type === p.type && l.asset_id === p.id));
      const visibleProvided = provided.filter((p) => linkedTo(p.type, p.id).some(seesUc) || (p.type === 'INTEGRATION' && integrationRows.some((r) => r.item.id === p.id && r.linked.some(seesUc))));
      const a = asset('VENDOR', { id: v.id, name: v.name, status: v.status, owner_account_id: v.owner_account_id }, null, {});
      return { item: { ...a.item, versionLabel: '', unlinked: linkedProvided.length === 0 }, show: vis.all || visibleProvided.length > 0 };
    })
    .filter((x) => x.show)
    .map((x) => x.item);
  return { agents: page(agents), useCases: page(useCases), datasets: page(datasets), tools: page(tools), models: page(models), vendors: page(vendors), integrations: page(integrations) };
}
/** True while the legacy operator-seeded Integration with no recorded version or owner exists (EX-1). Drives the data-derived Limitations notice. */
export async function legacyIntegrationExists(q: Trx): Promise<boolean> {
  const r = await sql<{ n: number }>`select count(*)::int as n from integrations where registered_by is null and (version is null or owner_account_id is null)`.execute(q);
  return (r.rows[0]?.n ?? 0) > 0;
}
