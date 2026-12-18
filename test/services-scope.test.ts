import { describe, expect, it } from 'vitest';
import { parseIdentity } from '../src/astral/index.js';
import { discoveryClause } from '../src/api/services/index.js';

describe('discoveryClause', () => {
  it('scopes discovery to the named services', () => {
    expect(JSON.stringify(discoveryClause(['inference']))).toBe(
      '{"Type":"mod.services.discover_service_action","Constraints":[{"Type":"mod.services.discovery_scope","Object":{"Rules":[{"Services":["inference"],"Nodes":[]}]}}],"Delegation":0}',
    );
  });

  it('carries the nodes', () => {
    const node = parseIdentity('02' + 'b'.repeat(64));

    const p = discoveryClause(['inference', 'chat'], { nodes: [node] });

    expect(p.Constraints![0]!.Object).toEqual({
      Rules: [{ Services: ['inference', 'chat'], Nodes: [node] }],
    });
  });

  it.each([
    ['an empty list', []],
    ['a name with a comma', ['a,b']],
  ])('refuses %s', (_, services) => {
    expect(() => discoveryClause(services)).toThrow(TypeError);
  });
});
