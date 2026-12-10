import { describe, expect, it } from 'vitest';
import { routeFor, validateSpec } from '../../src/platform/approval/approval-spec';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const G = '33333333-3333-4333-8333-333333333333';

const spec = {
  stages: [
    {
      key: 'review',
      name: 'Review',
      approvers: [{ type: 'group', groupId: G }],
      routes: [
        { when: "vendor in ['ACME', 'Gulf Trading']", match: { field: 'vendor', op: 'in', values: ['ACME', 'Gulf Trading'] }, approvers: [{ type: 'user', userId: A }] },
        { when: 'amount > 5000', approvers: [{ type: 'user', userId: B }] },
      ],
    },
  ],
};

describe('approval routing rules', () => {
  const stage = validateSpec(spec).spec!.stages[0]!;

  it('first matching rule wins', () => {
    expect(routeFor(stage, { vendor: 'ACME', amount: 9000 })).toEqual({ route: 0, approvers: [{ type: 'user', userId: A }] });
    expect(routeFor(stage, { vendor: 'Other', amount: 9000 }).route).toBe(1);
  });

  it('falls back to the stage approvers ("Otherwise")', () => {
    expect(routeFor(stage, { vendor: 'Other', amount: 100 })).toEqual({ route: null, approvers: [{ type: 'group', groupId: G }] });
  });

  it('a rule that cannot be evaluated does not match', () => {
    expect(routeFor(stage, { vendor: 'Other', amount: null }).route).toBeNull();
  });

  it('rejects a broken rule and a rule over a field the form lacks', () => {
    const bad = structuredClone(spec);
    bad.stages[0]!.routes[1]!.when = 'amount >';
    expect(validateSpec(bad).issues[0]!.path).toBe('stages.0.routes.1.when');
    expect(validateSpec(spec, new Set(['vendor'])).issues.map((i) => i.message)).toEqual(["field 'amount' is not on the form"]);
  });
});
