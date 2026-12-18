// api/apphost/consts — apphost op strings and wire type tags for the apphost protocol, one source of truth.

/** The `apphost.*` operation names, sent as the op of an apphost query. */
export const Ops = {
  register: 'apphost.register',
  requestContract: 'apphost.request_contract',
  raiseAppRequest: 'apphost.raise_app_request',
} as const;

/** Wire type tags of the apphost protocol objects and the answers of `apphost.request_contract`. */
export const Types = {
  accessToken: 'apphost.access_token',
  registerRequest: 'mod.apphost.register_request',
  /** The entry ID of a filed contract request, the first object of a pending `apphost.request_contract`. */
  requestID: 'object_id.sha256',
  /** The contract from the node to the app: the result of `apphost.request_contract`. */
  signedContract: 'mod.auth.signed_contract',
} as const;

/**
 * The answers a pending `apphost.request_contract` streams between the request
 * ID and its result, as the object types the spec names. A decline is an
 * answer: it does not end the wait.
 */
export const RequestAnswerTypes = {
  signedApproval: 'mod.user.signed_approval',
  signedDecline: 'mod.user.signed_decline',
  signedContractProposal: 'mod.user.signed_contract_proposal',
  contractSignature: 'mod.user.contract_signature',
} as const;

/**
 * The `error_message` texts of the apphost refusals, surfaced as the message of
 * a `RemoteError`. A message refusing an invalid clause starts with
 * `invalid clause: <type>:` and continues with the reason, or reads
 * `invalid clause: missing type`.
 */
export const Refusals = {
  registrationDeclined: 'registration declined',
  notPermitted: 'not permitted',
  invalidClause: 'invalid clause',
  noPermitsAsked: 'no permits asked',
  tooManyOpenContractRequests: 'too many open contract requests',
  tooManyOpenAppRequests: 'too many open app requests',
  invalidAppRequest: 'invalid app request',
  requestExpired: 'request expired',
  noUser: 'this node has no user',
} as const;
