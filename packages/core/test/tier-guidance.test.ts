import { describe, expect, it } from 'vitest';
import { actionsNeedingApproval } from '../src/tier-guidance';

const tool = (id: string, name: string, operation: string, riskLevel = 'LOW') => ({ id, name, operation, riskLevel });
const rule = (ruleId: string, over: Partial<{ scopeUseCase: string; scopeResource: string; scopeOperation: string; effect: string }> = {}) => ({ ruleId, scopeUseCase: '*', scopeResource: '*', scopeOperation: '*', effect: 'REQUIRE_APPROVAL', ...over });

describe('actionsNeedingApproval (R7.3, R7.4, R7.5): the same facts the policy engine uses, and never the tier', () => {
  it('lists a Tool whose operation type is FINANCIAL, DEPLOYMENT or DESTRUCTIVE, or whose risk level is CRITICAL (R7.4)', () => {
    const tools = [tool('1', 'refund', 'FINANCIAL'), tool('2', 'deploy', 'DEPLOYMENT'), tool('3', 'purge', 'DESTRUCTIVE'), tool('4', 'critical-read', 'READ', 'CRITICAL'), tool('5', 'draft', 'WRITE'), tool('6', 'send', 'EXTERNAL_COMMUNICATION')];
    expect(actionsNeedingApproval(tools, [], 'uc').map((a) => a.tool)).toEqual(['critical-read', 'deploy', 'purge', 'refund']);
    expect(actionsNeedingApproval(tools, [], 'uc').find((a) => a.tool === 'refund')!.reasons).toEqual(['its operation type is FINANCIAL']);
  });
  it('lists a Tool a policy rule requires approval for, with the rule named, honouring the rule scope (R7.5)', () => {
    const tools = [tool('1', 'draft', 'WRITE'), tool('2', 'send', 'EXTERNAL_COMMUNICATION')];
    expect(actionsNeedingApproval(tools, [rule('R-SEND', { scopeOperation: 'EXTERNAL_COMMUNICATION' })], 'uc')).toEqual([
      { tool: 'send', operation: 'EXTERNAL_COMMUNICATION', riskLevel: 'LOW', reasons: ['policy rule R-SEND requires approval'] },
    ]);
    expect(actionsNeedingApproval(tools, [rule('R-OTHER-UC', { scopeUseCase: 'another' })], 'uc')).toEqual([]);
    expect(actionsNeedingApproval(tools, [rule('R-DENY', { effect: 'DENY' })], 'uc')).toEqual([]);
    expect(actionsNeedingApproval(tools, [rule('R-EXACT', { scopeResource: '1' })], 'uc').map((a) => a.tool)).toEqual(['draft']);
  });
  it('gives every reason when several apply, and an empty list when none does', () => {
    expect(actionsNeedingApproval([tool('1', 'refund', 'FINANCIAL', 'CRITICAL')], [rule('R-ALL')], 'uc')[0]!.reasons).toEqual(['its operation type is FINANCIAL', 'its risk level is CRITICAL', 'policy rule R-ALL requires approval']);
    expect(actionsNeedingApproval([tool('1', 'draft', 'WRITE')], [], 'uc')).toEqual([]);
  });
});
