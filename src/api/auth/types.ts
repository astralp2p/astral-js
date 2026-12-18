// api/auth/types — the JSON value of a mod.auth.clause and its constraints bundle.

import type { WireEnvelope } from '../../astral/object.js';

/** Wire type tag of a clause. */
export const CLAUSE_TYPE = 'mod.auth.clause';

/**
 * A bundle as JSON: an array of `{ Type, Object }` envelopes (astral-go
 * `astral.Bundle` `MarshalJSON`).
 */
export type BundleValue = WireEnvelope[];

/**
 * The JSON value of a `mod.auth.clause`: a flat object keyed by the Go field
 * names (astral-go `api/auth/contract.go`).
 */
export interface ClauseValue {
  /**
   * The object type of the role or the action the clause names, e.g.
   * `mod.objects.read_object_action` or `mod.user.swarm_member_role`.
   */
  Type: string;
  /** The constraints that narrow the clause; `null` when it has none. */
  Constraints: BundleValue | null;
  /** How many hops a delegated chain may have below this clause (Go `Uint8`); `0` is non-delegable. */
  Delegation: number;
}

/** A clause, or a type name standing for a clause without constraints. */
export type ClauseInput = string | ClauseValue;

/**
 * Build a clause for `type`, narrowed by `constraints` when given.
 *
 * @throws {TypeError} On an empty type, a malformed constraints bundle or a
 *   delegation outside 0–255.
 */
export function clause(
  type: string,
  constraints: BundleValue | null = null,
  opts: { delegation?: number } = {},
): ClauseValue {
  return toClause({ Type: type, Constraints: constraints, Delegation: opts.delegation ?? 0 });
}

/**
 * Check a {@link ClauseInput} and return it as a fresh {@link ClauseValue}
 * holding exactly `Type`, `Constraints` and `Delegation`.
 *
 * A string is a type without constraints. Absent or empty constraints become
 * `null`, the form astral-go marshals a bundle without objects to; an absent
 * delegation becomes `0`. Whether a type is known, a role, or takes
 * constraints is for the node to judge: it answers
 * `invalid clause: <type>: <detail>`.
 *
 * @throws {TypeError} On an empty type, a constraints value that is not an
 *   array of `{ Type, Object }` envelopes, or a delegation that is not an
 *   integer from 0 to 255.
 */
export function toClause(c: ClauseInput): ClauseValue {
  if (typeof c === 'string') {
    if (c === '') throw new TypeError('empty clause type');
    return { Type: c, Constraints: null, Delegation: 0 };
  }
  if (typeof c !== 'object' || c === null) throw new TypeError('clause is not an object');

  const { Type, Constraints, Delegation } = c as Partial<ClauseValue>;
  if (typeof Type !== 'string' || Type === '') {
    throw new TypeError('clause Type is not a non-empty string');
  }
  if (Constraints !== null && Constraints !== undefined) {
    if (!Array.isArray(Constraints)) {
      throw new TypeError(`clause ${Type}: Constraints is not an array`);
    }
    for (const k of Constraints as unknown[]) {
      const env = k as WireEnvelope | null;
      if (
        typeof env !== 'object' ||
        env === null ||
        typeof env.Type !== 'string' ||
        env.Type === ''
      ) {
        throw new TypeError(`clause ${Type}: a constraint is not a { Type, Object } envelope`);
      }
    }
  }
  if (
    Delegation !== undefined &&
    (!Number.isInteger(Delegation) || Delegation < 0 || Delegation > 255)
  ) {
    throw new TypeError(`clause ${Type}: Delegation is not an integer from 0 to 255`);
  }

  return {
    Type,
    Constraints: Constraints && Constraints.length > 0 ? Constraints : null,
    Delegation: Delegation ?? 0,
  };
}
