// api/sys/consts — sys op strings and wire type tags for the sys protocol, one source of truth.

/** The `sys.*` operation names, sent as the op of a sys query. */
export const Ops = {
  registerManager: 'sys.register_manager',
} as const;

/** Wire type tags of the sys protocol objects. */
export const Types = {
  registerManagerRequest: 'mod.sys.register_manager_request',
  /** The answer of `sys.register_manager`, an apphost type. */
  accessToken: 'apphost.access_token',
} as const;

/**
 * The `error_message` texts of the sys refusals, surfaced as the message of a
 * `RemoteError`.
 */
export const Refusals = {
  notFresh: 'node is not fresh',
  /** The node refuses a request that names any policy binding. */
  policiesRemoved: 'policies are removed: send no Policies',
} as const;
