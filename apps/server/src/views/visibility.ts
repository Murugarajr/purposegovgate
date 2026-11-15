import { ALL_OBJECT_ROLES, FINDINGS_ROLES } from '@pgg/core';
import { sql, type RawBuilder } from 'kysely';
import type { Db } from '../db/pool';
import type { Trx } from '../db/tx';
// One definition of "what this person may see" (D6). Every list, count, search result, pagination total and individual object read in the Dashboard, the
// audit search, the read API and the MCP tools takes its filter from here, so an aggregate can never disagree with the list it summarizes.
//
//   Administrator, Reviewer, Auditor   every object (findings and lifecycle detail where R11.13 allows)
//   use-case owner                      only the use cases they are ASSIGNED to, and what is linked to them (the role name alone grants nothing)
//   anyone else (a plain Requester)     only their own requests, and no inventory objects
//
// The visibility is read fresh from the database on every call: a reassigned owner or a changed role takes effect at once.
export interface Viewer {
  id: string;
  roles: string[];
}
export interface Visibility {
  viewer: Viewer;
  /** Sees every object. */
  all: boolean;
  /** May see Findings (R11.13: Administrator, Reviewer, Auditor). */
  findings: boolean;
  /** Use cases the viewer is an assigned Accountable Owner of. Empty for an `all` viewer who is not also an owner. */
  ownedUseCases: string[];
  /** Owner roles the viewer holds, per use case. */
  ownerRoles: Map<string, string[]>;
  /** May see lifecycle detail and non-generic explanations: `all` viewers and owners of the affected use case. */
  hasAnyRole: boolean;
}
type Q = Db | Trx;
export async function loadVisibility(q: Q, viewer: Viewer): Promise<Visibility> {
  const acct = await (q as Db).selectFrom('accounts').select(['roles', 'active']).where('id', '=', viewer.id).executeTakeFirst();
  const roles = acct?.active ? acct.roles : [];
  const owned = acct?.active
    ? (await (q as Db).selectFrom('use_case_owners').select(['use_case_id', 'role']).where('account_id', '=', viewer.id).execute())
    : [];
  const ownerRoles = new Map<string, string[]>();
  for (const o of owned) ownerRoles.set(o.use_case_id, [...(ownerRoles.get(o.use_case_id) ?? []), o.role]);
  return {
    viewer: { id: viewer.id, roles },
    all: roles.some((r) => ALL_OBJECT_ROLES.includes(r)),
    findings: roles.some((r) => FINDINGS_ROLES.includes(r)),
    ownedUseCases: [...ownerRoles.keys()],
    ownerRoles,
    hasAnyRole: roles.length > 0,
  };
}
export const canSeeUseCase = (v: Visibility, useCaseId: string | null | undefined): boolean => v.all || (!!useCaseId && v.ownerRoles.has(useCaseId));
/** May the viewer see lifecycle detail and the non-generic explanation for an object of this use case (R11.13)? */
export const canSeeLifecycle = (v: Visibility, useCaseId: string | null | undefined): boolean => canSeeUseCase(v, useCaseId);
const uuidArray = (ids: string[]) => sql`${JSON.stringify(ids)}::jsonb`;
/**
 * SQL predicate over an `action_requests` row aliased `r` and its Agent aliased `ag` (the caller joins `agents ag on ag.id = r.agent_id`).
 * Administrator, Reviewer and Auditor: everything. Owners: requests of their use cases. Everyone: their own requests.
 */
export function requestVisible(v: Visibility): RawBuilder<boolean> {
  if (v.all) return sql<boolean>`true`;
  if (v.ownedUseCases.length === 0) return sql<boolean>`r.requester_account_id = ${v.viewer.id}`;
  return sql<boolean>`(r.requester_account_id = ${v.viewer.id} or ag.use_case_id::text in (select jsonb_array_elements_text(${uuidArray(v.ownedUseCases)})))`;
}
/** SQL predicate over a row that carries `use_case_id` (an Agent, a use case, an Alert). */
export function useCaseVisible(v: Visibility, column: RawBuilder<unknown>): RawBuilder<boolean> {
  if (v.all) return sql<boolean>`true`;
  if (v.ownedUseCases.length === 0) return sql<boolean>`false`;
  return sql<boolean>`${column}::text in (select jsonb_array_elements_text(${uuidArray(v.ownedUseCases)}))`;
}
/** The set of use case IDs a non-`all` viewer is limited to (empty for `all`, which means "no limit"). */
export const limitedUseCases = (v: Visibility): string[] | null => (v.all ? null : v.ownedUseCases);
