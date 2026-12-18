// api/services/scope — a discovery clause scoped to named services.
//
// Mirrors astral-go api/services/discover_service_action.go.

import type { Identity } from '../../astral/identity.js';
import type { ClauseValue } from '../auth/types.js';
import { validateName } from './names.js';

/** The action a discovery clause names. */
export const DISCOVERY_ACTION = 'mod.services.discover_service_action';

/** Wire type tag of the constraint that scopes a discovery clause. */
export const DISCOVERY_SCOPE_TYPE = 'mod.services.discovery_scope';

/**
 * Build a discovery clause scoped to `services`: one `mod.services.discovery_scope`
 * with one rule. A discovery clause without a scope allows nothing.
 *
 * No chain root answers `mod.services.discover_service_action`, so a contract
 * that carries this clause grants nothing: the user and a swarm manager hold
 * the action themselves, and a clause for it only passes the node's clause
 * check.
 *
 * @param services The services the clause allows discovering; at least one.
 * @param opts `nodes` limits the rule to providers contributed by these nodes;
 *   absent or empty allows every node.
 * @throws {TypeError} On an empty list or an invalid service name.
 */
export function discoveryClause(
  services: string[],
  opts: { nodes?: Identity[] } = {},
): ClauseValue {
  if (services.length === 0) throw new TypeError('no service names');
  for (const name of services) {
    try {
      validateName(name);
    } catch (err) {
      throw new TypeError((err as Error).message);
    }
  }
  return {
    Type: DISCOVERY_ACTION,
    Constraints: [
      {
        Type: DISCOVERY_SCOPE_TYPE,
        Object: { Rules: [{ Services: [...services], Nodes: [...(opts.nodes ?? [])] }] },
      },
    ],
    Delegation: 0,
  };
}
