// api/sys/types — the JSON values of the sys protocol objects.
//
// Spec: .ai/system/protocols/sys/types/. Field names are the Go struct's
// exported names (astral-go api/sys).

import type { ClauseValue } from '../auth/types.js';

/**
 * The input of `sys.register_manager`: the JSON `value` of a
 * `mod.sys.register_manager_request`. `Name` means what it means in a
 * `mod.apphost.register_request`; it has no `Vfs` or `Evaluator`, and the node
 * refuses a JSON object that carries a field the type lacks.
 */
export interface RegisterManagerRequestValue {
  /** The name the app gives itself; the node does not verify it. */
  Name: string;
  /**
   * The clauses the manager asks to hold in the node's contract to it, each a
   * `mod.auth.clause` value. The field keeps its name `ContractPermits`. Send
   * it empty: the manager's powers come from its appointment.
   */
  ContractPermits: ClauseValue[];
  /**
   * Removed: the node refuses a request that names any
   * `mod.sys.policy_binding`, so the list is always empty.
   */
  Policies: [];
}
