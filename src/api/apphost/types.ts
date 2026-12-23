// api/apphost/types — the JSON values of the apphost protocol objects.
//
// Spec: .ai/system/protocols/apphost/types/. Field names are the Go struct's
// exported names (astral-go api/apphost).

import type { Identity } from '../../astral/identity.js';

/**
 * The JSON `value` of an `apphost.access_token` {@link AstralObject}: the fresh
 * guest credentials minted by `apphost.register`.
 */
export interface AccessTokenValue {
  /** The new guest identity (66-hex string). */
  Identity: Identity;
  /** The access token to authenticate future connections with. */
  Token: string;
  /** The token's expiry timestamp (RFC 3339 string). */
  ExpiresAt: string;
}

/**
 * The input of `apphost.register`: the JSON `value` of a
 * `mod.apphost.register_request`. It asks for no clauses: the app holds the
 * hosting contract the node issues it and asks for actions with
 * `apphost.request_contract`.
 */
export interface RegisterRequestValue {
  /** The name the app gives itself; the node does not verify it. */
  Name: string;
  /**
   * `true` asks the node to create the VFS of the new identity, `false`
   * registers the app without one. Absent or `null` means `true`.
   */
  Vfs?: boolean | null;
  /**
   * `true` names the app the evaluator of its own identity, which answers
   * for every VFS of the app, at `astral://<app identity>:vfs.authorize`; `false` leaves the evaluator
   * empty. Absent or `null` means `true`. Without a VFS it has no effect.
   */
  Evaluator?: boolean | null;
}
