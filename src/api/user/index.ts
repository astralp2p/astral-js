// api/user — the user protocol client (swarm membership, adoption, expulsion).
// Built on the apphost WebSocket client's query. Ops: expel, info, adopt,
// swarmStatus, deriveIdentity, bootstrap, join.

/**
 * The `user` protocol client: the app-facing slice of a node's swarm
 * membership — read the node's state, adopt a node into the swarm, join a
 * swarm, expel a node, and claim an unclaimed node.
 *
 * A thin, typed wrapper over a {@link Host} that speaks the `user.*` operations
 * as the protocol spec serves them (`.ai/system/protocols/user/ops/user.{expel,
 * info,adopt,swarm_status,derive_identity,bootstrap,join}.md`, and
 * `.../types/mod.user.{info,derive_identity_result,bootstrap_result}.md`).
 *
 * The membership ceremony of earlier astrald versions (`user.new_node_contract`,
 * `user.accept_membership`, `user.accept_contract`) is gone: a node joins with
 * {@link User.join}, or is adopted with {@link User.adopt}, and its Membership
 * is a contract the swarm's issuer signs on an approval. The remaining
 * `user.*` ops (`user.answer_request`, `user.swarm_requests`, `user.introduce`,
 * `user.carry_join`, …) have no client method here and are intentionally
 * omitted.
 *
 * SIGNED OBJECTS travel as their `{ Type, Object }` JSON envelopes and are
 * carried here as pass-through {@link AstralObject}s — the SDK does not impose
 * a schema on `mod.auth.signed_contract` or `mod.user.signed_expulsion`. The
 * {@link SignedContract} and {@link SignedExpulsion} aliases below name the
 * expected type for readability; each is exactly an {@link AstralObject}.
 *
 * @module api/user
 */

import type { Host } from '../../apphost/host.js';
import {
  Ops,
  BOOTSTRAP_RESULT_TYPE,
  DERIVE_IDENTITY_RESULT_TYPE,
  INFO_TYPE,
  type Power,
} from './consts.js';
import type { AstralObject } from '../../astral/object.js';
import { ObjectTypes, eos, isError } from '../../astral/object.js';
import type { Identity } from '../../astral/identity.js';
import { parseIdentity } from '../../astral/identity.js';
import { ProtocolError, RemoteError, readErrorMessage } from '../../astral/errors.js';

export {
  BOOTSTRAP_RESULT_TYPE,
  DERIVE_IDENTITY_RESULT_TYPE,
  INFO_TYPE,
  NodeStates,
  Powers,
} from './consts.js';
export type { NodeState, Power } from './consts.js';

/**
 * A signed swarm ban (`mod.user.signed_expulsion`) as a pass-through
 * {@link AstralObject}. Its `value` carries the Go `SignedExpulsion`'s JSON
 * shape (the embedded `Expulsion` body plus `IssuerSig`).
 */
export type SignedExpulsion = AstralObject;

/**
 * A signed authorization contract (`mod.auth.signed_contract`) as a
 * pass-through {@link AstralObject}. Its `value` carries the embedded contract
 * body (`Issuer`, `Subject`, `Clauses`, `ExpiresAt`, `RequestID`) plus its
 * signatures; the nested shapes are intentionally left untyped.
 */
export type SignedContract = AstralObject;

/**
 * The JSON `value` of a `mod.user.info` {@link AstralObject}, as reported by
 * `user.info`: the node's state and manager, and on a `claimed` node the user
 * this node belongs to. `NodeAlias`, `UserAlias`, `ContractID` and `Contract`
 * are empty unless `State` is `claimed`. `Contract` is the active signed
 * contract and passes through untyped.
 */
export interface UserInfoValue {
  /** The node's alias; empty unless `State` is `claimed`. */
  NodeAlias: string;
  /** The user's alias; empty unless `State` is `claimed`. */
  UserAlias: string;
  /** The active contract's object id (`data1…` string); `null` unless `State` is `claimed`. */
  ContractID: string | null;
  /** The active signed contract — pass-through, shape not imposed; `null` unless `State` is `claimed`. */
  Contract: unknown;
  /**
   * The node's state, one of the {@link NodeStates}: `fresh`, `unclaimed` or
   * `claimed`. Kept as sent; empty when the node sent none.
   */
  State: string;
  /** The node's manager, the identity `sys.register_manager` appointed; `null` when none is appointed. */
  Manager: Identity | null;
}

/**
 * The JSON `value` of a swarm-member {@link AstralObject}, one per node
 * streamed by `user.swarm_status`.
 */
export interface SwarmMemberValue {
  /** The member node's identity (66-hex string). */
  Identity: Identity;
  /** The member node's alias. */
  Alias: string;
  /** Whether a link to the member is currently up. */
  Linked: boolean;
}

/**
 * The JSON `value` of a `mod.user.bootstrap_result` {@link AstralObject}: the
 * reply of `user.bootstrap`. Field names are the Go struct's exported names
 * (astral-docs `protocols/user/types/mod.user.bootstrap_result.md`).
 */
export interface BootstrapResultValue {
  /** The user that now owns the node: the issuer of its active contract. */
  Identity: Identity;
  /**
   * The BIP-39 words the node generated, separated by single spaces. Empty when
   * the caller sent the words.
   */
  Mnemonic: string;
  /**
   * An apphost access token issued for the user, valid for 365 days. A session
   * that connects with it acts as the user. Empty when the node sent none.
   */
  Token: string;
}

/**
 * The JSON `value` of a `mod.user.derive_identity_result` {@link AstralObject}:
 * the reply of `user.derive_identity`. Field names are the Go struct's exported
 * names (astral-docs `protocols/user/types/mod.user.derive_identity_result.md`).
 */
export interface DeriveIdentityResultValue {
  /**
   * The user the words derive along `m/1791'/0'/0'/0/0`: the user
   * `user.bootstrap` claims the node for with the same words and passphrase.
   */
  Identity: Identity;
  /**
   * The BIP-39 words the node generated, separated by single spaces. Empty when
   * the caller sent the words.
   */
  Mnemonic: string;
}

/** Options for {@link User.bootstrap} and {@link User.deriveIdentity}. */
export interface BootstrapOptions {
  /** The BIP-39 passphrase of the seed. The seed has no passphrase when omitted or empty. */
  passphrase?: string;
}

/** Options for {@link User.deriveIdentity}: the options of {@link User.bootstrap}. */
export type DeriveIdentityOptions = BootstrapOptions;

/** Options for {@link User.adopt} and {@link User.join}. */
export interface PowersOptions {
  /**
   * The powers given besides the Membership, sent as the `powers` argument, a
   * comma list: `manage_swarm` (the swarm manager role) and `manage_user_data`
   * (the swarm trusted member role). Absent or empty gives the Membership
   * alone. Each word may appear once. A request for `manage_swarm` is approved
   * by the user alone.
   */
  powers?: Power[];
}

/**
 * The `powers` query argument of `opts`, or `undefined` when there are none.
 *
 * @throws {TypeError} On a word that is not a power, or a power twice; nothing
 *   is routed then. The node refuses both with `invalid powers`.
 */
function powersArg(opts: PowersOptions): string | undefined {
  const powers = opts.powers ?? [];
  if (powers.length === 0) return undefined;
  const seen = new Set<string>();
  for (const w of powers as string[]) {
    if ((w !== 'manage_swarm' && w !== 'manage_user_data') || seen.has(w)) {
      throw new TypeError(`invalid powers: want manage_swarm or manage_user_data, each once: ${w}`);
    }
    seen.add(w);
  }
  return powers.join(',');
}

/** Read an optional string field of a reply value; absent or `null` reads as empty. */
function optionalString(type: string, v: Record<string, unknown>, field: string): string {
  const s = v[field];
  if (s === undefined || s === null) return '';
  if (typeof s !== 'string') throw new ProtocolError(`${type}: ${field} is not a string`);
  return s;
}

/**
 * Parse a reply of `op` that must be an object of `type` carrying `Identity`
 * and `Mnemonic`, rejecting any other shape with a {@link ProtocolError}.
 * Returns the parsed identity and words plus the raw value for further fields.
 */
function parseWordsResult(
  op: string,
  type: string,
  o: AstralObject,
): { Identity: Identity; Mnemonic: string; value: Record<string, unknown> } {
  if (o.type !== type) {
    throw new ProtocolError(`${op}: unexpected object type ${JSON.stringify(o.type)}`);
  }
  const v = o.value;
  if (typeof v !== 'object' || v === null || Array.isArray(v)) {
    throw new ProtocolError(`${o.type}: value is not an object`);
  }
  const value = v as Record<string, unknown>;
  const mnemonic = optionalString(o.type, value, 'Mnemonic');
  try {
    return { Identity: parseIdentity(value.Identity as string), Mnemonic: mnemonic, value };
  } catch (err) {
    throw new ProtocolError(`${o.type}: ${(err as Error).message}`);
  }
}

/** Parse the `user.info` reply, rejecting any other shape with a {@link ProtocolError}. */
function parseInfo(o: AstralObject): UserInfoValue {
  if (o.type !== INFO_TYPE) {
    throw new ProtocolError(`${Ops.info}: unexpected object type ${JSON.stringify(o.type)}`);
  }
  const v = o.value;
  if (typeof v !== 'object' || v === null || Array.isArray(v)) {
    throw new ProtocolError(`${o.type}: value is not an object`);
  }
  const value = v as Record<string, unknown>;
  const contractID = value.ContractID ?? null;
  if (contractID !== null && typeof contractID !== 'string') {
    throw new ProtocolError(`${o.type}: ContractID is neither a string nor null`);
  }
  const manager = value.Manager ?? null;
  let managerID: Identity | null = null;
  if (manager !== null) {
    try {
      managerID = parseIdentity(manager as string);
    } catch (err) {
      throw new ProtocolError(`${o.type}: Manager: ${(err as Error).message}`);
    }
  }
  return {
    NodeAlias: optionalString(o.type, value, 'NodeAlias'),
    UserAlias: optionalString(o.type, value, 'UserAlias'),
    ContractID: contractID,
    Contract: value.Contract ?? null,
    State: optionalString(o.type, value, 'State'),
    Manager: managerID,
  };
}

/** Parse the `user.bootstrap` reply, rejecting any other shape with a {@link ProtocolError}. */
function parseBootstrapResult(o: AstralObject): BootstrapResultValue {
  const {
    Identity: id,
    Mnemonic: mnemonic,
    value,
  } = parseWordsResult(Ops.bootstrap, BOOTSTRAP_RESULT_TYPE, o);
  return { Identity: id, Mnemonic: mnemonic, Token: optionalString(o.type, value, 'Token') };
}

/** Parse the `user.derive_identity` reply, rejecting any other shape with a {@link ProtocolError}. */
function parseDeriveIdentityResult(o: AstralObject): DeriveIdentityResultValue {
  const { Identity: id, Mnemonic: mnemonic } = parseWordsResult(
    Ops.deriveIdentity,
    DERIVE_IDENTITY_RESULT_TYPE,
    o,
  );
  return { Identity: id, Mnemonic: mnemonic };
}

/**
 * Run an op that takes BIP-39 words the way `user.bootstrap` and
 * `user.derive_identity` do, and parse its single reply with `parse`.
 *
 * Omitted `words` sends `generate=true` and streams nothing; given `words`
 * stream as one `string16` followed by `eos`. Empty or blank `words` throw a
 * `TypeError` before any query is sent. `passphrase` travels as the
 * `passphrase` query argument, omitted when empty.
 */
async function wordsOp<T>(
  host: Host,
  op: string,
  words: string | undefined,
  opts: BootstrapOptions,
  parse: (o: AstralObject) => T,
): Promise<T> {
  // why: an empty form field must not reach the node as words the caller
  // never sees; generating is asked for by omitting the words.
  if (words !== undefined && words.trim() === '') {
    throw new TypeError(`${op}: words are empty; omit them to generate new words`);
  }
  const generate = words === undefined;
  const stream = await host.query(op, {
    args: {
      generate: generate ? true : undefined,
      passphrase: opts.passphrase || undefined,
    },
  });
  try {
    if (!generate) {
      // why: a query string is logged, the stream is not.
      stream.send({ type: ObjectTypes.String16, value: words });
      stream.send(eos());
    }

    for await (const o of stream) {
      if (isError(o)) throw new RemoteError(readErrorMessage(o) ?? 'remote error');
      return parse(o);
    }
    // The node closed/ended the stream without a result.
    throw new ProtocolError(`${op} returned no result`);
  } finally {
    stream.close();
  }
}

/**
 * A client for the node's `user` protocol, bound to a connected {@link Host}.
 *
 * @example
 * ```ts
 * const host = await connect('ws://127.0.0.1:8625', { token });
 * const user = new User(host);
 *
 * // Read the node's state, then bring a node into the swarm with a power.
 * const info = await user.info();
 * const membership = await user.adopt(node, { powers: ['manage_user_data'] });
 *
 * // Ban a node from the swarm (requires an active contract + issuer rights).
 * const ban = await user.expel('phone');                  // mod.user.signed_expulsion
 * ```
 */
export class User {
  private readonly host: Host;

  /** Bind a `user` client to a connected {@link Host}. */
  constructor(host: Host) {
    this.host = host;
  }

  /**
   * Permanently ban `nodeID` from the swarm and return the signed
   * {@link SignedExpulsion} (the ban).
   *
   * Sends query `user.expel?identity=<nodeID>` and decodes the node's single
   * result — a `mod.user.signed_expulsion` object — returned verbatim as an
   * {@link AstralObject}. The ban is identity-level and irreversible. Only the
   * user holds `mod.user.expel_node_action`: a swarm manager does not expel.
   *
   * WIRE — the node to expel is the `identity` query argument (a hex public
   * key or a name the directory resolves), NOT a streamed object; the result is
   * a single object. Passing an {@link Identity} or its string form both fold
   * to the same `identity=<id>` arg.
   *
   * REFUSALS arrive as an `error_message`, surfaced as a {@link RemoteError}:
   * `origin not allowed: network`, `no active contract`, `unknown identity`,
   * `zero identity`, `not permitted`, `cannot expel the swarm user`, or
   * `no signing scheme available for key <user key>: ...` when this node holds
   * no signing key of the user (file an expel request instead). An accepted
   * query that yields no object rejects with a {@link ProtocolError}.
   *
   * @param nodeID The node to expel (an {@link Identity} or its string form).
   * @returns The `mod.user.signed_expulsion` {@link AstralObject}.
   */
  async expel(nodeID: Identity | string): Promise<SignedExpulsion> {
    const objs = await this.host.call(Ops.expel, { args: { identity: nodeID } });
    if (objs.length === 0) {
      throw new ProtocolError('user.expel returned no signed expulsion');
    }
    return objs[0]!;
  }

  /**
   * Read the node's state and manager, and on a claimed node the user this
   * node belongs to.
   *
   * Sends `user.info` (no arguments) and returns the `value` of the node's
   * single `mod.user.info` result, parsed into a {@link UserInfoValue}. The
   * node answers in every state: `State` tells a `fresh` node (which appoints
   * a manager with `sys.register_manager`) from an `unclaimed` one (which
   * a manager or the node claims with {@link User.bootstrap} or
   * {@link User.join}) and a `claimed` one; `Manager` is the appointed manager
   * or `null`. On a `fresh` or `unclaimed` node every caller gets `State` and
   * `Manager`, and the aliases, `ContractID` and `Contract` are empty. On a
   * `claimed` node the caller must hold `mod.user.see_swarm_action` (the user
   * and every node in the same local swarm hold it by default), and the reply
   * also carries the aliases and the active contract with its id.
   *
   * The node's gate decides which sessions reach the op; by default it admits
   * `user.info` in every state, with a token or without, and a refused session
   * gets a wire `denied` (a {@link Denied} from {@link Host.query}). On a
   * `claimed` node an unauthorized caller gets an `error_message`
   * "not permitted", a {@link RemoteError}. An accepted query that yields no
   * object, or an object other than a well-formed `mod.user.info`, rejects
   * with a {@link ProtocolError}.
   *
   * @returns The {@link UserInfoValue}: the node's state and manager, plus the
   *   active user on a claimed node.
   */
  async info(): Promise<UserInfoValue> {
    const objs = await this.host.call(Ops.info);
    if (objs.length === 0) {
      throw new ProtocolError('user.info returned no info');
    }
    return parseInfo(objs[0]!);
  }

  /**
   * Bring `node`, a node without an active contract, into the swarm of this
   * node's user, through this node as its carrier, and return the Membership
   * `node` now holds.
   *
   * Sends `user.adopt?node=<node>[&powers=<list>]`. This node asks `node`, as
   * itself, to run `user.join` through this node with the `powers` the caller
   * names, and carries the join with `user.carry_join`. The reply is the
   * `mod.auth.signed_contract` of the Membership, returned verbatim as an
   * {@link AstralObject}. It carries the swarm member role and the highest role
   * of `powers`. The caller must hold `mod.user.adopt_node_action`: the user
   * does, and so does a holder of the swarm manager role, unless `powers` names
   * `manage_swarm`, which only the user grants.
   *
   * REFUSALS arrive as an `error_message`, surfaced as a {@link RemoteError}:
   * `origin not allowed: network`, `no active contract`, `unknown identity`,
   * `zero identity`, `cannot join self`, `not permitted`,
   * `identity expelled from swarm`, `node is already a swarm member`,
   * `invalid powers: ...`, `route not found`, or an error `user.join` answers
   * on `node` (`node already claimed`, `request expired`, …). An accepted query
   * that yields no object rejects with a {@link ProtocolError}.
   *
   * @param node The node to adopt (a hex public key, an alias, or an
   *   {@link Identity}).
   * @param opts {@link PowersOptions}: the powers to give besides the
   *   Membership.
   * @returns The issued `mod.auth.signed_contract` {@link AstralObject}.
   * @throws {TypeError} On a power that is not a power or is named twice;
   *   nothing is routed then.
   */
  async adopt(node: Identity | string, opts: PowersOptions = {}): Promise<SignedContract> {
    const objs = await this.host.call(Ops.adopt, { args: { node, powers: powersArg(opts) } });
    if (objs.length === 0) {
      throw new ProtocolError('user.adopt returned no signed contract');
    }
    return objs[0]!;
  }

  /**
   * List the nodes currently in the user's swarm.
   *
   * Sends `user.swarm_status` (no arguments); the node streams one
   * swarm-member object per node holding a Membership in force from the same
   * user (this node included), terminated by `eos`. Each member's `value` is returned
   * shaped like {@link SwarmMemberValue} (`Identity` / `Alias` / `Linked`).
   *
   * WIRE — the member objects are tagged `mod.users.swarm_member` (plural
   * `users`, unlike every other `mod.user.*` tag); the tag is not inspected
   * here, so either form passes through. The caller must hold
   * `mod.user.see_swarm_action`. A node without an active contract answers
   * `no active contract`, an unauthorized caller `not permitted`, and an
   * encoding failure streams an `error_message`; each is surfaced as a
   * {@link RemoteError} by {@link Host.call}.
   *
   * @returns One {@link SwarmMemberValue} per swarm member.
   */
  async swarmStatus(): Promise<SwarmMemberValue[]> {
    const objs = await this.host.call(Ops.swarmStatus);
    return objs.map((o) => o.value as SwarmMemberValue);
  }

  /**
   * Return the user that BIP-39 `words` derive, without claiming the node.
   *
   * The node derives the user's key from the words along `m/1791'/0'/0'/0/0`
   * with the derivation of {@link User.bootstrap}, so the same words and
   * passphrase give the identity `user.bootstrap` claims the node for. The node
   * stores nothing, signs nothing and changes no state. The reply is a
   * `mod.user.derive_identity_result`, returned as its
   * {@link DeriveIdentityResultValue}. Omitted `words` asks the node to
   * generate 24 words; the reply's `Mnemonic` then carries them and the node
   * keeps no copy. With `words` given, `Mnemonic` is empty. Empty or blank
   * `words` throw a `TypeError` before any query is sent.
   *
   * A client that sets up a node for a new user calls this without `words`,
   * shows the words and the identity, and sends the same words to
   * {@link User.bootstrap} once the user has recorded them. A client that
   * restores a user sends the user's words and shows the identity before the
   * claim.
   *
   * WIRE — as {@link User.bootstrap}: `words` travel in the stream as one
   * `string16` followed by `eos`, never in the query string; without `words`
   * the query carries `generate=true` and the stream carries nothing;
   * `passphrase` travels as the `passphrase` query argument, omitted when
   * empty. (Go `Client.DeriveIdentity`, server `OpDeriveIdentity`.)
   *
   * LIVE-NODE CAVEAT. The node's gate admits `user.derive_identity` by default
   * on an `unclaimed` and a `claimed` node from a session with a token, and
   * refuses it on a `fresh` node and from a session without a token with a wire
   * `denied` (a {@link Denied} from {@link Host.query}). Past the gate the node
   * streams an `error_message`, surfaced as a {@link RemoteError}, when the
   * query's origin is not local (`origin not allowed: <origin>`), when the
   * words are not valid BIP-39 words, when the node runs without the
   * `bip137sig` module, or when word generation fails.
   * A reply other than a `mod.user.derive_identity_result`, or none, rejects
   * with a {@link ProtocolError}.
   *
   * @param words The BIP-39 words, separated by whitespace; the node generates
   *   24 words when omitted.
   * @param opts.passphrase The BIP-39 passphrase of the seed.
   * @returns The {@link DeriveIdentityResultValue}: the user's identity and,
   *   when the node generated them, the words.
   */
  async deriveIdentity(
    words?: string,
    opts: DeriveIdentityOptions = {},
  ): Promise<DeriveIdentityResultValue> {
    return wordsOp(this.host, Ops.deriveIdentity, words, opts, parseDeriveIdentityResult);
  }

  /**
   * Claim this unclaimed node for the user that BIP-39 `words` derive, in one
   * call, and return that user with an access token for it.
   *
   * The node derives the user's key from the words along `m/1791'/0'/0'/0/0`,
   * signs the claim contract as the user and as itself, stores the user's key,
   * activates the contract, and issues an apphost access token for the user.
   * The reply is a `mod.user.bootstrap_result`, returned as its
   * {@link BootstrapResultValue}. Omitted `words` asks the node to generate 24
   * words; the reply's `Mnemonic` then carries them and is the only copy
   * anywhere. With `words` given, `Mnemonic` is empty. Empty or blank `words`
   * throw a `TypeError` before any query is sent. A client that confirms the
   * user's backup before the claim draws the words with
   * {@link User.deriveIdentity} and sends them here.
   *
   * WIRE — `words` travel in the stream as one `string16` followed by `eos`,
   * never in the query string: a query string is logged, the stream is not.
   * Without `words` the query carries `generate=true` and the stream carries
   * nothing. `passphrase` travels as the `passphrase` query argument, a name
   * the node redacts in its logs; it is omitted when empty. (Go
   * `Client.Bootstrap`, server `OpBootstrap`.)
   *
   * LIVE-NODE CAVEAT. The manager calls with its App token from
   * `sys.register_manager`. The node's gate admits `user.bootstrap` by default
   * on an `unclaimed` node from a session with a token, and refuses it on a
   * `fresh` node and from a session without a token with a wire `denied` (a
   * {@link Denied} from {@link Host.query}). Past the gate the node streams an
   * `error_message`, surfaced as a {@link RemoteError}: `origin not allowed:
   * <origin>` when the origin is not local, `node already claimed` when the node
   * has an active contract, `not permitted` when the caller is neither the node
   * nor the node's manager, and when the words are not valid BIP-39 words, when
   * the node runs without the `bip137sig` module, when signing or storage
   * fails, or when the access token cannot be issued (the node is then
   * claimed). A reply other
   * than a `mod.user.bootstrap_result`, or none, rejects with a
   * {@link ProtocolError}.
   *
   * @param words The BIP-39 words, separated by whitespace; the node generates
   *   24 words when omitted.
   * @param opts.passphrase The BIP-39 passphrase of the seed.
   * @returns The {@link BootstrapResultValue}: the user's identity, the user's
   *   access token and, when the node generated them, the words.
   */
  async bootstrap(words?: string, opts: BootstrapOptions = {}): Promise<BootstrapResultValue> {
    return wordsOp(this.host, Ops.bootstrap, words, opts, parseBootstrapResult);
  }

  /**
   * Make this unclaimed node join the swarm of `node`, a member of that swarm,
   * and return the Membership this node now holds as its active contract.
   *
   * Sends `user.join?node=<node>[&powers=<list>]`. `node` is the carrier: this
   * node files a join request through it with `user.carry_join`, and the issuer
   * of the swarm approves it or declines. The reply is the Membership, a
   * `mod.auth.signed_contract` returned verbatim as an {@link AstralObject}. It
   * carries the swarm member role and the highest role of `powers`.
   *
   * REFUSALS arrive as an `error_message`, surfaced as a {@link RemoteError}:
   * `origin not allowed: <origin>`, `node already claimed`, `not permitted`
   * (the caller is neither the node nor the node's manager; a caller with no
   * identity counts as the node), `identity expelled from swarm`,
   * `route not found`, `carrier shows no membership of its own`,
   * `membership does not match the join`,
   * `carrier ended the join without a membership`,
   * `too many open join requests`, `request expired`, or another message when
   * the carrier cannot be reached or signing, storing or claiming fails. The
   * node's gate admits `user.join` by default on an `unclaimed` node from a
   * session with a token, and refuses it on a `fresh` node and from a session
   * without a token with a wire `denied` (a {@link Denied}). An accepted query
   * that yields no object rejects with a {@link ProtocolError}.
   *
   * @param node The carrier, a member of the swarm to join: a hex public key,
   *   an alias, or an {@link Identity}.
   * @param opts {@link PowersOptions}: the powers asked for besides the
   *   Membership; the issuer approves them or declines.
   * @returns The `mod.auth.signed_contract` {@link AstralObject}.
   * @throws {TypeError} On a power that is not a power or is named twice;
   *   nothing is routed then.
   */
  async join(node: Identity | string, opts: PowersOptions = {}): Promise<SignedContract> {
    const objs = await this.host.call(Ops.join, { args: { node, powers: powersArg(opts) } });
    if (objs.length === 0) {
      throw new ProtocolError('user.join returned no signed contract');
    }
    return objs[0]!;
  }
}
