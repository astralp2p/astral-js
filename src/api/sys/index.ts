// api/sys — the sys protocol client (the node's manager appointment).
// Built on the apphost WebSocket client's query. Ops: registerManager.

/**
 * The `sys` protocol client: appoint the node's manager.
 *
 * A thin, typed wrapper over a {@link Host} that speaks the `sys.*`
 * operations. The sys protocol holds the node's lifecycle: its state
 * (`fresh`, `unclaimed`, `claimed`, read with `user.info`) and its manager.
 * The manager is the App identity {@link Sys.registerManager} appoints. Its
 * powers come from its appointment (the actions listed under the manager in
 * the sys spec), not from clauses; it may claim the node with `user.bootstrap`
 * or `user.join` under its App token, and acts as the node for a local query
 * through a row of the sys module. Policies are removed: the node answers the
 * requests in SwarmState with `user.answer_request`.
 *
 * Grounded in the protocol spec under `.ai/system/protocols/sys/`:
 *   - `ops/sys.register_manager.md` with
 *     `types/mod.sys.register_manager_request.md`.
 *
 * @module api/sys
 */

import type { Host } from '../../apphost/host.js';
import { isError, obj } from '../../astral/object.js';
import { ProtocolError, RemoteError, readErrorMessage } from '../../astral/errors.js';
import { toClause, type ClauseInput } from '../auth/types.js';
import type { AccessTokenValue } from '../apphost/types.js';
import { Ops, Types } from './consts.js';
import type { RegisterManagerRequestValue } from './types.js';

export { Ops, Types, Refusals } from './consts.js';
export type { RegisterManagerRequestValue } from './types.js';
export type { AccessTokenValue } from '../apphost/types.js';

/** Options for {@link Sys.registerManager}. */
export interface RegisterManagerOptions {
  /** The name the app gives itself, sent as `Name`; the node does not verify it. */
  name?: string;
  /**
   * The clauses the manager asks to hold in the node's contract to it, sent as
   * `ContractPermits` (the wire field keeps that name). A clause names an
   * action; a role is refused. A clause grants only what a chain root of the
   * node answers (its own VFS and, on a claimed node, object reads and
   * searches and `mod.vfs.read_action` on any VFS), so send none: the
   * manager's powers come from its appointment. A string is a type without
   * constraints.
   */
  contractClauses?: ClauseInput[];
}

/**
 * A client for the node's `sys` protocol operations, bound to a connected
 * {@link Host}.
 *
 * @example
 * ```ts
 * const host = await connect('ws://127.0.0.1:8625');   // a fresh node
 * const manager = await new Sys(host).registerManager({ name: 'control-plane' });
 * ```
 */
export class Sys {
  private readonly host: Host;

  /** Bind a `sys` protocol client to a connected {@link Host}. */
  constructor(host: Host) {
    this.host = host;
  }

  /**
   * Provision a fresh App identity as `Apphost.register` does and appoint it
   * the node's manager; return its credentials.
   *
   * Opens `sys.register_manager` with no arguments and streams one
   * `mod.sys.register_manager_request` carrying {@link RegisterManagerOptions.name},
   * {@link RegisterManagerOptions.contractClauses} (as `ContractPermits`) and an
   * empty `Policies` list, also for a bare `registerManager()`, because the op
   * reads one object. The node signs the manager's hosting contract itself
   * (the hosted identity role plus every clause asked), records the
   * appointment, and returns the manager's token as the `value` of a single
   * `apphost.access_token` object. The node is then `unclaimed`; the manager
   * may claim it with `user.bootstrap` or `user.join` under this token. Only a
   * `fresh` node appoints a manager. The query must come from a local origin.
   *
   * REFUSAL PATHS. The node checks the request first: a clause that fails the
   * clause check gets a {@link RemoteError} `invalid clause: <type>: <detail>`
   * (a role: `a role is not requestable`), and a request that names a policy
   * gets `policies are removed: send no Policies`. A node that is not fresh (it
   * has a manager, has an active contract, or has held one before) answers a
   * {@link RemoteError} "node is not fresh" ({@link Refusals}.notFresh). A query
   * from a network origin gets an `error_message`, a {@link RemoteError}. The
   * node's gate answers a wire `denied`, a {@link Denied}, where it does not
   * admit the op: by default on an `unclaimed` node (the default
   * `gate.tokenless` and the `fresh` list of `gate.states` hold
   * `sys.register_manager`). Any later failure streams an `error_message`, a
   * {@link RemoteError}, and leaves the node `fresh`.
   *
   * @param opts Optional {@link RegisterManagerOptions}.
   * @returns The manager's {@link AccessTokenValue} (`Identity`, `Token`, `ExpiresAt`).
   * @throws {TypeError} If a clause is malformed; nothing is routed then.
   */
  async registerManager(opts: RegisterManagerOptions = {}): Promise<AccessTokenValue> {
    const value: RegisterManagerRequestValue = {
      Name: opts.name ?? '',
      ContractPermits: (opts.contractClauses ?? []).map(toClause),
      Policies: [],
    };
    const request = obj(Types.registerManagerRequest, value);

    const op = Ops.registerManager;
    const stream = await this.host.query(op);
    try {
      // No eos: the op reads exactly one object.
      stream.send(request);

      for await (const o of stream) {
        if (isError(o)) throw new RemoteError(readErrorMessage(o) ?? 'remote error');
        if (o.type === Types.accessToken) return o.value as AccessTokenValue;
        throw new ProtocolError(`${op}: unexpected object type ${o.type}`);
      }
      throw new ProtocolError(`${op} returned no access token`);
    } finally {
      stream.close();
    }
  }
}
