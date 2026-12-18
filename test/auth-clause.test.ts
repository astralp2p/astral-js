import { describe, expect, it } from 'vitest';
import { clause, toClause, type ClauseValue } from '../src/api/auth/index.js';

const SCOPE = [{ Type: 'mod.services.discovery_scope', Object: { Rules: [] } }];

describe('toClause', () => {
  it('reads a string as a type without constraints', () => {
    expect(toClause('mod.objects.read_object_action')).toEqual({
      Type: 'mod.objects.read_object_action',
      Constraints: null,
      Delegation: 0,
    });
  });

  it('keeps exactly Type, Constraints and Delegation', () => {
    const p = { Type: 'a.b', Constraints: SCOPE, Delegation: 2, Extra: 1 } as ClauseValue;

    const out = toClause(p);

    expect(Object.keys(out)).toEqual(['Type', 'Constraints', 'Delegation']);
    expect(out).toEqual({ Type: 'a.b', Constraints: SCOPE, Delegation: 2 });
    expect(out).not.toBe(p);
  });

  it('turns empty or absent constraints into null and absent delegation into 0', () => {
    expect(toClause({ Type: 'a.b', Constraints: [] } as unknown as ClauseValue)).toEqual({
      Type: 'a.b',
      Constraints: null,
      Delegation: 0,
    });
    expect(toClause({ Type: 'a.b' } as ClauseValue)).toEqual({
      Type: 'a.b',
      Constraints: null,
      Delegation: 0,
    });
  });

  it.each([
    ['an empty string', ''],
    ['an empty Type', { Type: '', Constraints: null, Delegation: 0 }],
    ['a fractional Delegation', { Type: 'a.b', Constraints: null, Delegation: 1.5 }],
    ['a negative Delegation', { Type: 'a.b', Constraints: null, Delegation: -1 }],
    ['a Delegation above 255', { Type: 'a.b', Constraints: null, Delegation: 256 }],
    ['a constraint without Type', { Type: 'a.b', Constraints: [{ Object: {} }], Delegation: 0 }],
    ['non-array Constraints', { Type: 'a.b', Constraints: { Type: 'x' }, Delegation: 0 }],
    ['null', null],
  ])('refuses %s', (_, p) => {
    expect(() => toClause(p as unknown as ClauseValue)).toThrow(TypeError);
  });
});

describe('clause', () => {
  it('builds a constrained clause', () => {
    expect(clause('a.b', SCOPE)).toEqual({ Type: 'a.b', Constraints: SCOPE, Delegation: 0 });
    expect(clause('a.b', null, { delegation: 1 })).toEqual({
      Type: 'a.b',
      Constraints: null,
      Delegation: 1,
    });
  });
});
