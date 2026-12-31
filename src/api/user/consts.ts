// api/user/consts — apphost op strings for the user protocol, one source of truth.

/** The `user.*` operation names, sent as the op of an apphost query. */
export const Ops = {
  expel: 'user.expel',
  info: 'user.info',
  adopt: 'user.adopt',
  swarmStatus: 'user.swarm_status',
  bootstrap: 'user.bootstrap',
  deriveIdentity: 'user.derive_identity',
  join: 'user.join',
} as const;

/**
 * The name of the VFS of a node that holds its SwarmState: one folder per entry
 * kind at the root, and in it one file per entry, `/<kind>/<entry ID>`. Pass it
 * as `name` to the ops of `api/vfs`; without it they act on the node's VFS
 * `default`.
 */
export const SWARM_STATE_VFS = 'swarmstate';

/** Wire type tag of the `user.info` reply. */
export const INFO_TYPE = 'mod.user.info';

/**
 * The node states `user.info` reports in `State`. `fresh`: no manager and no
 * active contract ever held; the node admits the appointment of a manager.
 * `unclaimed`: no active contract, and a manager is appointed or a contract was
 * held before. `claimed`: the node has an active contract.
 */
export const NodeStates = {
  fresh: 'fresh',
  unclaimed: 'unclaimed',
  claimed: 'claimed',
} as const;

/** One of the {@link NodeStates}. */
export type NodeState = (typeof NodeStates)[keyof typeof NodeStates];

/** Wire type tag of the `user.bootstrap` reply. */
export const BOOTSTRAP_RESULT_TYPE = 'mod.user.bootstrap_result';

/** Wire type tag of the `user.derive_identity` reply. */
export const DERIVE_IDENTITY_RESULT_TYPE = 'mod.user.derive_identity_result';

/**
 * The powers `user.adopt` and `user.join` take besides the Membership, one
 * word each. `manage_swarm` names the swarm manager role and
 * `manage_user_data` the swarm trusted member role; a request for
 * `manage_swarm` is approved by the user alone.
 */
export const Powers = {
  manageSwarm: 'manage_swarm',
  manageUserData: 'manage_user_data',
} as const;

/** One of the {@link Powers} words. */
export type Power = (typeof Powers)[keyof typeof Powers];
