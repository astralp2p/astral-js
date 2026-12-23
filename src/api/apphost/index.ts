// api/apphost — the apphost protocol client (guest registration, contract requests, app requests).
// Built on the apphost WebSocket client's query. Ops: register, requestContract,
// raiseAppRequest. The manager appointment is the sys protocol (`astral-js/api/sys`).

/**
 * The `apphost` protocol client: bootstrap a guest identity on the node, ask
 * the swarm for the clauses an app needs, and raise a request for the swarm to
 * answer. The node's manager is appointed with `sys.register_manager`
 * (`Sys.registerManager` at `astral-js/api/sys`).
 *
 * A thin, typed wrapper over a {@link Host} that speaks the `apphost.*`
 * OPERATIONS (queries routed to the apphost module) — distinct from
 * `astral-js/apphost`, the WebSocket client library itself (whose
 * `Host.register` registers an inbound-query handler and is unrelated to the
 * `apphost.register` op below).
 *
 * Grounded in the protocol spec under `.ai/system/protocols/apphost/`:
 *   - `ops/apphost.register.md` with `types/mod.apphost.register_request.md`;
 *   - `ops/apphost.request_contract.md` with `../auth/types/mod.auth.clause.md`;
 *   - `ops/apphost.raise_app_request.md` with `types/mod.apphost.app_request.md`.
 *
 * The node keeps no node-local grants: an app holds the hosting contract its host
 * issued, which carries the hosted identity role and nothing else, and asks for
 * actions with {@link Apphost.requestContract}. The remaining `apphost.*` ops
 * (token management, handlers, object holds, `whoami`, …) are ADVANCED for
 * this client and intentionally omitted.
 *
 * @module api/apphost
 */

import type { Host } from '../../apphost/host.js';
import type { Identity } from '../../astral/identity.js';
import type { AstralObject } from '../../astral/object.js';
import { eos, isError, obj } from '../../astral/object.js';
import { ProtocolError, RemoteError, readErrorMessage } from '../../astral/errors.js';
import type { ObjectID } from '../../astral/objectid.js';
import { CLAUSE_TYPE, toClause, type ClauseInput } from '../auth/types.js';
import { Ops, RequestAnswerTypes, Types } from './consts.js';
import type { AccessTokenValue, RegisterRequestValue } from './types.js';

export { Ops, Types, RequestAnswerTypes, Refusals } from './consts.js';
export type { AccessTokenValue, RegisterRequestValue } from './types.js';

/**
 * Options for {@link Apphost.register}.
 */
export interface RegisterOptions {
  /** The name the app gives itself, sent as `Name`; the node does not verify it. */
  name?: string;
  /**
   * Whether the node creates the VFS of the new identity, sent as `Vfs`.
   * Absent: not sent, and the node creates it. `false` registers the app
   * without a VFS; {@link RegisterOptions.evaluator} then has no effect.
   */
  vfs?: boolean;
  /**
   * Whether the node names the app the evaluator of its own identity, which
   * answers for every VFS of the app, at
   * `astral://<app identity>:vfs.authorize`, sent as `Evaluator`. Absent: not
   * sent, and the node names the app. An app that does not serve
   * `vfs.authorize` passes `false`, which leaves the evaluator empty;
   * otherwise every VFS read or write the built-in rules refuse waits for the
   * question to time out.
   */
  evaluator?: boolean;
}

/** Options for {@link Apphost.requestContract}. */
export interface RequestContractOptions {
  /**
   * Called with each object the node streams while the request is pending: the
   * request's entry ID (`object_id.sha256`), then every answer
   * (`mod.user.signed_approval`, `mod.user.signed_decline`,
   * `mod.user.signed_contract_proposal`, `mod.user.contract_signature`), in
   * the order they arrive. Not called when a live chain answers at once.
   */
  onProgress?: (o: AstralObject) => void;
  /**
   * Aborting closes the stream, which stops the wait; the call then rejects
   * with the signal's reason. The request stays filed, and a later call with
   * the same clauses re-attaches to it.
   */
  signal?: AbortSignal;
}

/** The outcome of {@link Apphost.requestContract}. */
export interface ContractRequestResult {
  /**
   * The entry ID of the filed request; `null` when a live chain covered the
   * clauses and the node answered at once without a request.
   */
  requestId: ObjectID | null;
  /**
   * The answers the node streamed before the result, in arrival order, each as
   * sent. A decline is an answer and does not end the wait. Empty when the
   * node answered at once.
   */
  answers: AstralObject[];
  /**
   * The `mod.auth.signed_contract` from this node to the app: the contract that
   * has the app as `Subject` and holds each clause. Passed through untyped.
   */
  contract: AstralObject;
}

/**
 * A client for the node's `apphost` protocol operations, bound to a connected
 * {@link Host}.
 *
 * @example
 * ```ts
 * const host = await connect('ws://127.0.0.1:8625');   // anonymous
 * const apphost = new Apphost(host);
 * const { Token, Identity } = await apphost.register({
 *   name: 'My App',
 *   evaluator: false, // this app does not serve vfs.authorize
 * });
 *
 * // reconnect with the token, then ask the swarm for a read of objects:
 * const app = new Apphost(await connect(url, { token: Token }));
 * const { contract } = await app.requestContract(['mod.objects.read_object_action']);
 * ```
 */
export class Apphost {
  private readonly host: Host;

  /** Bind an `apphost` protocol client to a connected {@link Host}. */
  constructor(host: Host) {
    this.host = host;
  }

  /**
   * Provision a fresh guest identity end-to-end and return its credentials.
   *
   * Opens `apphost.register` with no arguments and streams one
   * `mod.apphost.register_request` carrying {@link RegisterOptions.name}, also
   * for a bare `register()`, because the op reads one object; it carries `Vfs`
   * and `Evaluator` only when {@link RegisterOptions.vfs} and
   * {@link RegisterOptions.evaluator} are given. The request asks for no
   * clauses. The node files a registration request in SwarmState and waits
   * until an approver that auth allows approves it (the user and every holder
   * of the swarm manager role; this node itself only while its
   * `register_self_approve` setting is on, and a node holding the swarm
   * manager role approves on its own). It then generates a new keypair, signs
   * and stores the hosting contract between the new identity and the node,
   * which carries the hosted identity role and nothing else, and issues an
   * access token valid for 10 years — returned as the `value` of a single
   * `apphost.access_token` object, shaped like {@link AccessTokenValue}.
   *
   * Unless `vfs` is `false`, the node also creates the VFS of the new identity
   * and, unless `evaluator` is `false`, names the app the evaluator of its
   * own identity at `astral://<app identity>:vfs.authorize`. An app that does not serve
   * `vfs.authorize` passes `evaluator: false`.
   *
   * REFUSAL PATHS. A registration the approvers decline ends at the request's
   * `Timeout` (1 hour) with a {@link RemoteError} "registration declined"; on
   * an unclaimed node the message reads `registration declined: this node is
   * unclaimed and register_self_approve is off`, and a cap answers
   * `registration declined: 4 requests of this name and origin are open` or
   * `registration declined: 64 registration requests of this node are open`.
   * A query from a network origin gets an `error_message`, a
   * {@link RemoteError}. The node's gate answers a wire `denied`, a
   * {@link Denied}, where it does not admit the op: by default on a `fresh`
   * node, which appoints a manager first with `sys.register_manager`
   * (`Sys.registerManager` at `astral-js/api/sys`). Any other failure past
   * accept (key generation, contract signing, token minting, creating the VFS
   * or naming its evaluator) streams an `error_message`, a {@link RemoteError}.
   *
   * @param opts Optional {@link RegisterOptions}.
   * @returns The minted {@link AccessTokenValue} (`Identity`, `Token`, `ExpiresAt`).
   * @throws {TypeError} If `vfs` or `evaluator` is given and is not a boolean;
   *   nothing is routed then.
   */
  async register(opts: RegisterOptions = {}): Promise<AccessTokenValue> {
    const request = obj(Types.registerRequest, registerFields(opts));
    const stream = await this.host.query(Ops.register);
    try {
      // No eos: the op reads exactly one object.
      stream.send(request);

      for await (const o of stream) {
        if (isError(o)) throw new RemoteError(readErrorMessage(o) ?? 'remote error');
        if (o.type === Types.accessToken) return o.value as AccessTokenValue;
        throw new ProtocolError(`${Ops.register}: unexpected object type ${o.type}`);
      }
      throw new ProtocolError(`${Ops.register} returned no access token`);
    } finally {
      stream.close();
    }
  }

  /**
   * Ask the swarm for `clauses` for this session's own identity and wait for
   * the contract that grants them.
   *
   * Opens `apphost.request_contract` with no arguments, streams one
   * `mod.auth.clause` object per clause, ends the input with `eos`, and reads
   * the node's answer. The caller must hold the hosted identity role, which an
   * app holds through the hosting contract its node issued: connect with the
   * app's access token. Any other caller, and a session that carries no
   * identity, is answered `not permitted`. The node sets the `Delegation` of
   * each clause to zero.
   *
   * A clause names an action the node knows. A role is refused
   * (`invalid clause: <type>: a role is not requestable`), as is an unknown
   * type (`invalid clause: <type>: unknown type`), a bare role check, and
   * constraints the action does not evaluate (`invalid clause: <type>: takes no
   * constraints`). The node does not ask whether an approver can root the
   * clause: only a clause that a chain root answers for the approver is ever
   * approved, so ask for what the swarm can give an app — reads of objects
   * (`mod.objects.read_object_action`, `mod.objects.search_object_action`) and
   * of a VFS (`mod.vfs.read_action`). `mod.services.discover_service_action`
   * and `mod.vfs.write_action` are never approved.
   *
   * When a live chain already covers the clauses the node answers its contract
   * at once. Otherwise it files a request in SwarmState (`Timeout` 1 hour),
   * sends the request's entry ID and each answer as SwarmState receives it
   * (see {@link RequestContractOptions.onProgress}), and ends with the
   * contract, or `request expired`. A decline is an answer and does not end the
   * wait. The wait lasts while the caller stays connected: aborting
   * {@link RequestContractOptions.signal} ends it, and a later call with the
   * same clauses re-attaches to the same request.
   *
   * Refusals arrive as an `error_message`, surfaced as a {@link RemoteError}:
   * `origin not allowed: network` (or the web origin), `not permitted`,
   * `this node has no user`, `unexpected object: <type>`, `no permits asked`,
   * `invalid clause: ...`, `too many open contract requests` (4 open requests
   * for one app, 16 for the node), and `request expired`. The node's gate
   * refuses a session without a token, and every session on a `fresh` or
   * `unclaimed` node, with a wire `denied` (a {@link Denied}).
   *
   * @param clauses The clauses to ask for; at least one. A string is a type
   *   without constraints; a {@link ClauseValue} carries its constraints.
   * @param opts {@link RequestContractOptions}.
   * @returns The {@link ContractRequestResult}: the request's entry ID (or
   *   `null` for a live chain), the answers, and the signed contract.
   * @throws {TypeError} On an empty or malformed clause list; nothing is
   *   routed then.
   * @throws {ProtocolError} On an object the op does not define, or a stream
   *   that ends with no contract.
   */
  async requestContract(
    clauses: ClauseInput[],
    opts: RequestContractOptions = {},
  ): Promise<ContractRequestResult> {
    if (clauses.length === 0) throw new TypeError('no clauses');
    const values = clauses.map(toClause);
    const { signal, onProgress } = opts;
    signal?.throwIfAborted();

    const op = Ops.requestContract;
    const stream = await this.host.query(op);
    const close = () => stream.close();
    signal?.addEventListener('abort', close, { once: true });
    try {
      for (const v of values) stream.send(obj(CLAUSE_TYPE, v));
      stream.send(eos());

      let requestId: ObjectID | null = null;
      const answers: AstralObject[] = [];
      for await (const o of stream) {
        if (isError(o)) throw new RemoteError(readErrorMessage(o) ?? 'remote error');
        if (o.type === Types.signedContract) {
          return { requestId, answers, contract: o };
        }
        if (requestId === null && o.type === Types.requestID) {
          if (typeof o.value !== 'string') {
            throw new ProtocolError(`${op}: request ID is not a string`);
          }
          requestId = o.value as ObjectID;
          onProgress?.(o);
        } else if (requestId !== null && isRequestAnswer(o.type)) {
          answers.push(o);
          onProgress?.(o);
        } else {
          throw new ProtocolError(`${op}: unexpected object type ${o.type}`);
        }
      }
      signal?.throwIfAborted();
      throw new ProtocolError(`${op} returned no contract`);
    } finally {
      signal?.removeEventListener('abort', close);
      stream.close();
    }
  }

  /**
   * Raise a request for this session's own identity: ask the swarm for a yes
   * or no about `intent` for `subject`, and return the request's entry ID.
   *
   * Sends `apphost.raise_app_request?subject=<subject>&intent=<intent>`. The
   * node builds a `mod.apphost.app_request` with the caller as `FiledBy`, signs
   * it with the key it minted for the app, adds it to SwarmState and answers
   * the entry ID at once; it does not wait for an answer, and the request's
   * `Timeout` is 1 hour after it is filed. The app learns the outcome by
   * following SwarmState, where it sees the entries that concern it and no
   * others. The caller must hold the hosted identity role: connect with the
   * app's access token.
   *
   * Refusals arrive as an `error_message`, surfaced as a {@link RemoteError}:
   * `origin not allowed: network` (or the web origin), `not permitted`,
   * `this node has no user`, `invalid app request`,
   * `too many open app requests` (64 open requests for one app), or another
   * message when the request cannot be signed or SwarmState refuses it. The
   * node's gate refuses an `unclaimed` or a `fresh` node first.
   *
   * @param subject The identity the request concerns, as a hex public key, a
   *   name the directory resolves, or an {@link Identity}. It may be another app.
   * @param intent What the app asks for: 1 to 64 printable ASCII bytes,
   *   unverified.
   * @returns The entry ID of the filed request.
   * @throws {TypeError} On an empty `subject`, or an `intent` that is empty,
   *   longer than 64 bytes or holds a byte that is not printable ASCII;
   *   nothing is routed then.
   * @throws {ProtocolError} On a reply that is not an `object_id.sha256`.
   */
  async raiseAppRequest(subject: Identity | string, intent: string): Promise<ObjectID> {
    if (subject === '') throw new TypeError('empty subject');
    if (!/^[\x20-\x7e]{1,64}$/.test(intent)) {
      throw new TypeError('intent is not 1 to 64 printable ASCII bytes');
    }
    const op = Ops.raiseAppRequest;
    const objs = await this.host.call(op, { args: { subject, intent } });
    const o = objs[0];
    if (o === undefined) throw new ProtocolError(`${op} returned no request ID`);
    if (o.type !== Types.requestID || typeof o.value !== 'string') {
      throw new ProtocolError(`${op}: unexpected object type ${o.type}`);
    }
    return o.value as ObjectID;
  }
}

/** Whether `type` is one of the answers a pending contract request streams. */
function isRequestAnswer(type: string): boolean {
  return (Object.values(RequestAnswerTypes) as string[]).includes(type);
}

/**
 * The `mod.apphost.register_request` fields of `opts`. An absent `vfs` or
 * `evaluator` leaves its field out, which the node reads as `true`.
 */
function registerFields(opts: RegisterOptions): RegisterRequestValue {
  const value: RegisterRequestValue = { Name: opts.name ?? '' };
  if (opts.vfs !== undefined) value.Vfs = checkBool('vfs', opts.vfs);
  if (opts.evaluator !== undefined) value.Evaluator = checkBool('evaluator', opts.evaluator);
  return value;
}

/** Return `v`, the register option called `name`, checked to be a boolean. */
function checkBool(name: string, v: unknown): boolean {
  if (typeof v !== 'boolean') throw new TypeError(`${name} is not a boolean: ${String(v)}`);
  return v;
}
