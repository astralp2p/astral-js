# AI context — astral-js

Context for an AI assistant helping a developer **build an app on astral-js**
(and for maintaining the SDK itself). The protocol truth is the `system`
submodule (astral-docs); this file is the map.

## What astral-js is

A browser JavaScript client (TypeScript typings) for **astrald** over the
**apphost WebSocket**, speaking **`astral.json.v1`**. Everything is JSON: values
are their JSON forms (Identity = 66-hex string or `'anyone'`; ObjectID =
`data1…` string, or `data0…` for a partial id, which is read and never emitted;
Nonce = 16-hex; Zone = `dvn` subset; bytes = base64). There is
no binary codec here — a native IPC transport is a future addition behind the
same `Session` / `Transport` seam.

## Layers (mirrors astral-go: `astral/` + `lib/apphost` + `api/<p>`)

- `src/astral/` — pure wire primitives, no I/O. The `AstralObject` `{ type, value }`
  model and the `{ Type, Object }` wire envelope (`wrap`/`unwrap`); `obj`/`ack`/
  `eos`/`error` + `isEos`/`isAck`/`isError`; `Identity`/`ObjectID`/`Nonce`/`Zone`
  string types + `parseIdentity`/`parseObjectID`; `decodeObjectID`/
  `encodeObjectID` (an id ↔ its 8-byte size + 32-byte sha256 digest, mirroring
  astral-go's `ParseID`/`String`: both text forms decode, `data1` alone
  encodes); the error hierarchy +
  `queryErrorForCode` + `isRetryable` (true for `QueryRejected` 6 or 7 and
  for `Timeout`); `buildQueryString` (255-byte cap). Exported at
  `astral-js/astral` and re-exported from the root.
- `src/apphost/` — the WebSocket client, a faithful port of the astrald
  apphost-js reference client onto the primitives. `connect(url,{token})` →
  `Host`; `Host.query(qs, opts)` → `Stream`; `Host.call`/`callOne` (collect to
  eos); `Host.register(id, handler)` → `Registration`; `IncomingQuery` with
  `accept()`/`reject(code)`. Behind `transport.ts` (the only socket creator),
  `receiver.ts` (NDJSON queue), and `session.ts` (the `Session`/`Transport`
  seam). Exported at `astral-js/apphost`; the root `astral-js` re-exports just
  `connect` (plus the primitives) as a convenience entry.
- `src/api/<p>/` — one client class per protocol, each taking a `Host`:
  `Dir` (`astral-js/api/dir`), `Crypto` (`api/crypto`), `Tree` (`api/tree`),
  `Objects` (`api/objects`), `Sys` (`api/sys`), … Each method folds args into
  a query string and decodes the result via astral-core.

## Load-bearing invariants (do not break)

- **`{ Type, Object }` ↔ `{ type, value }`** is mapped in exactly one place
  (`astral/object.ts` `wrap`/`unwrap`); everything above works in `{ type, value }`.
- **Fresh WebSocket per operation.** `connect` handshakes once and closes; every
  `query`/`register`/`accept` opens a new socket. No pooling. The registration
  socket is the one long-lived socket; each `accept()` opens its own.
- **The receiver attaches before the socket opens** — the node sends
  `host_info_msg` immediately on open, and neither the DOM `WebSocket` nor `ws`
  buffers pre-listener messages (see `transport.openSocket` + `session.open`).
- Wire object type tags are the **short forms** (`identity`, `object_id.sha256`,
  `nonce64`, `eos`, `ack`, `string8`, …), not the fully-qualified names in the
  spec prose.

## Protocol clients (basic ops)

- **dir** — `resolve(name)→Identity`, `getAlias(id)→string`, `setAlias(id, alias?)→void`.
- **crypto** — `publicKey({scheme?})`, `signText(text,{key?,scheme?})`, `verifyTextSignature(text,sig,key)→boolean`,
  `signHash(hash,{key?,scheme?})` (scheme sent explicitly, `asn1` default), `verifyHashSignature(hash,sig,key)→boolean`.
- **tree** — `get(path,{follow?})` (object, or a live `Stream` with `follow`),
  `set(path, value)` (bidirectional: stream the value + eos, read ack),
  `list(path)→AsyncIterable<string>`, `delete(path,{recursive?})`.
- **objects** — `probe(id)`, `contains(id)→boolean`,
  `find(id)→AsyncIterable<Identity>`,
  `store(objects,{repo?})→ObjectID[]` (bidirectional: stream the objects + eos,
  collect one id per object),
  `registerBlueprint(bp|bp[])→ObjectID[]` (batch: define an object type; struct
  or alias kind — node-memory-only, requires `mod.objects.register_blueprint_action`),
  `getBlueprint(type)→Blueprint` (read a registered type back),
  `repositories()→RepositoryInfoValue[]` (the repository tree; `Kind` is
  `repository` or `group` — an empty group looks like a leaf in `Children`).
- **user** — swarm membership: `expel(nodeID)`;
  status/management: `info()→UserInfoValue` (answers in every node state:
  `State` is `fresh`/`unclaimed`/`claimed` (`NodeStates`), `Manager` the
  identity `sys.register_manager` appointed, or `null`; aliases and contract
  are empty unless `claimed` — the claim probe, not a rejection),
  `adopt(node, {powers?})→SignedContract` (sends `node` and `powers`, a comma list of
  `manage_swarm` / `manage_user_data` (`Powers`), each once),
  `swarmStatus()→SwarmMemberValue[]` (member tag is the plural
  `mod.users.swarm_member`); setup of an unclaimed node:
  `deriveIdentity(words?, {passphrase?})→DeriveIdentityResultValue` (the user
  the words derive, with the derivation of `bootstrap`; claims nothing),
  `bootstrap(words?, {passphrase?})→BootstrapResultValue` (claims the node in
  one call; the reply's `Token` is an apphost access token for the user), and
  `join(carrier, {powers?})→SignedContract` (the node joins the swarm of a member node, with powers asked for).
  For `deriveIdentity` and `bootstrap` the words travel in the stream, never in
  the query; no words sends `generate=true` and the reply's `Mnemonic` carries
  the generated words.
- **auth** — authorization contracts: `signContract(contract)` (a contract carries `Clauses`);
  `clause(type, constraints?, {delegation?})` / `toClause` build a `mod.auth.clause`
  value `{Type, Constraints, Delegation}` (`ClauseValue`).
- **services** — provider: `advertise(handlers)→Binding` (`{ [service]: (caller) => Offering | null }`;
  `change(...callers)`, `changeAll()`, `close()`, `done`); consumer: `discover(names, follow?)→DiscoveryStream`
  of `not_granted` / `update` / `removed` / `initial` events (a `removed` names its `cause`), and
  `watch(names)→Watcher` (`offerings()`, `removals()`, `notGranted()`, `initial`, `onChange`, `done`,
  `close`). `{ reach: 'swarm' }` on discover/watch carries the discovery to the
  node's swarm. Names travel as one comma-separated `services` argument. No
  re-advertise after a disconnect: the app opens a new binding.
- **nearby** — LAN discovery: `broadcast()`, `list()→AstralObject[]` of
  `mod.nearby.status` (`Identity` is `null` for a Stealth peer no recognizer
  matched; alias travels inside the `Attachments` bundle).
- **nodes** — links and endpoints: `links()→AstralObject[]` of
  `mod.nodes.link_info` (a fact about now), `resolveEndpoints(id)→AstralObject[]`
  of `mod.nodes.endpoint_with_ttl` (a fact about the past; empty is an answer,
  not a failure), `newLink(target,{endpoint?,strategies?})→LinkInfoValue`.
  Endpoints nested in a value stay `{Type,Object}` wire adapters — the library
  unwraps the frame envelope only.
- **bip137sig** — BIP-39 key ceremony (all key material stays node-side):
  `newEntropy({bits?})`, `mnemonic(entropy)→string`,
  `seed(phrase,{passphrase?})`, `deriveKey(seed,{path?})` (the three input ops
  stream one object + eos, read one reply).
- **apphost** (ops, `astral-js/api/apphost` — distinct from the client lib) —
  `register({name?, vfs?, evaluator?})→AccessTokenValue`
  (mint a guest identity + token; streams one `mod.apphost.register_request`
  `{Name, Vfs, Evaluator}`, which asks for no clauses; `vfs`/`evaluator` are
  sent as `Vfs`/`Evaluator` only when given, absent means `true`: the node
  creates the app's VFS and names the app its evaluator at
  `<app>:vfs.authorize`; an app that does not serve that op passes
  `evaluator: false`),
  `requestContract(clauses, {onProgress?, signal?})→{requestId, answers, contract}`
  (`apphost.request_contract`: streams one `mod.auth.clause` per clause, then
  `eos`; a live chain answers the `mod.auth.signed_contract` at once with
  `requestId` `null`, otherwise the node sends the request's `object_id.sha256`,
  each answer — `signed_approval`, `signed_decline`, `signed_contract_proposal`,
  `contract_signature` — and the contract, or `request expired`; a decline does
  not end the wait; a role clause is refused),
  `raiseAppRequest(subject, intent)→ObjectID` (`apphost.raise_app_request`:
  `subject` and a 1–64 byte printable-ASCII `intent` as arguments; answers the
  entry ID without waiting). Both need the app's own token (the hosted identity
  role). Refusals are `RemoteError`s whose messages are listed in `Refusals`.
  The node keeps no node-local grants, so the client has no grant methods.
  `discoveryClause(services)` (at `api/services`)
  builds a scoped `mod.services.discover_service_action` clause; no contract
  grants that action (the user and a swarm manager hold it), so it only passes
  the clause check.
- **sys** (`astral-js/api/sys`) — the node's lifecycle (state and manager):
  `registerManager({name?, contractClauses?})→AccessTokenValue`
  (`sys.register_manager`: appoint the manager of a `fresh` node; streams one
  `mod.sys.register_manager_request` `{Name, ContractPermits: Clause[], Policies: []}`;
  send no clauses, the manager's powers come from its appointment; `Policies`
  are removed and always sent empty; a node that is not fresh answers
  `node is not fresh`, `Refusals.notFresh`). The default gate lists
  `sys.register_manager` in `gate.tokenless` and `gate.states.fresh`. Hard
  rename: there is no `apphost.register_manager`.

- **vfs** (`astral-js/api/vfs`) — named VFSes: one identity holds several,
  told apart by name. Every method whose op takes `vfs` takes the options
  `vfs` and `name`, each sent only when given (absent `vfs` is the caller,
  absent `name` is `DEFAULT_NAME`, `default`; an invalid name is a `TypeError`
  and nothing is routed): `ls(path?)→EntryValue[]`, `stat(path)→EntryValue`,
  `statfs()→InfoValue`, `write(path, content)→EntryValue`, `mkdir(path)`,
  `move(from, to)→EntryValue`, `remove(path, {recursive?})`,
  `touch(path)→EntryValue` (the node's time), `chtimes(path, time)→EntryValue`
  (exactly `time`, a `Date` or an RFC 3339 string); administration takes `vfs`
  as its first argument: `create(vfs, {name?})`,
  `setEvaluator(vfs, {name?, endpoint?})`, and
  `setQuota(vfs, {bytes?, inodes?, vfses?})` (the identity's limits, which
  cover all its VFSes together; no `name`; each limit is sent only when given,
  and an absent one stays as it is); `volumes()→InfoValue[]` takes nothing.
  There is no `setIdentityQuota`: every limit belongs to the identity.
  `mod.vfs.info` carries `Name` after `VFS`; `Usage`, `Quota`, `Inodes` and
  `InodeLimit` are the identity's totals and limits, and `VFSUsage`,
  `VFSInodes`, `VFSCount` and `VFSLimit` follow `Evaluator`. A new VFS past the
  identity's VFS limit is refused with `no vfses left`
  (`Refusals.noVfsesLeft`). The actions carry `Name` after `VFSID`. `write` queries
  with `in=text`, reads the `ack`, sends `blob` chunks as text-encoding lines
  (`#[]:<base64>`, at most `WRITE_CHUNK_SIZE` bytes each) through
  `Stream.sendText`, then `#[mod.objects.commit_msg]`, and reads the entry: the
  node's JSON receiver cannot decode an untyped `blob`, and the apphost socket
  relays the frames' bytes to the op unchanged after accept. `readClause` /
  `writeClause` build clauses whose constraints list identities (every VFS of
  the identity) and `ref(vfs, name)` (`mod.vfs.ref`, one named VFS). No
  `read` (raw bytes, see Deferred) and no `authorize` (an app serves it).

Method names mirror the op strings (camelCase of the op's operation segment):
`user.swarm_status`→`swarmStatus`, `dir.resolve`→`resolve`, etc. The three
above (user/auth/services) pass complex signed objects — `SignedContract`,
`SignedExpulsion`, `services.update` — through as `AstralObject` (a clause is
typed as `ClauseValue`, `{Type, Constraints, Delegation}`, at `api/auth`;
`Contract` and `Bundle` contents stay pass-through). They need
**live-node confirmation** of the
signing/exchange choreography before being treated as frozen.

## Deferred / caveats

- Verified against astrald **0254e00c + astral-go 95921c24 (astrald PR #836)**
  and astral-docs **69e02c5f**, on 2026-12-18: unit tests, and the live check
  `test/live.test.ts` (see the README, "Verified against").
- Deferred: native IPC (binary unix/tcp) transport, `objects.read` and
  `vfs.read` (raw unframed bytes — not representable over JSON: the node
  splits them into text frames on newlines, keeps back the bytes after the
  last one, and a frame that is not UTF-8 fails the socket), the advanced
  protocol ops
  (`dir.apply_filters`/`alias_map`, `tree.mount`,
  the `objects` write ops beyond `store`/blueprint
  registration, the `apphost` token-management ops).
- **Needs live-node confirmation** (flagged in the source JSDoc): `crypto.public_key`
  and `crypto.verify_text_signature` (the Go ops read a _streamed_ key/signature
  object, not the query arg — the astral-py query form is used here), and
  `objects.contains` (default-repository dependency), and the settings-app
  batch (`nearby`, `bip137sig`, `user.{info,adopt,swarm_status}`,
  `objects.store` — grounded in the spec + the astrald server ops, exercised
  only by the settings app's earlier hand-rolled client). Confirm against a
  running node before treating these as frozen.

## Spec (the `system` submodule = astral-docs)

- Transport / encoding: `system/topics/astral-ipc.md`, `ws-transport.md`,
  `json-encoding.md`, `op-modes.md`.
- Per-protocol: `system/protocols/<name>/` (apphost, dir, crypto, tree, objects, …).
- Pinned at a specific commit; update it deliberately via `git submodule update --remote`.

## Working on the SDK

- `npm run check` = typecheck + lint + test + build; every change must keep it green.
- Tests are deliberately basic: dependency-free unit tests for the astral-core
  primitives (`test/astral.test.ts` — envelope, identity, nonce, zone,
  query-string encoding, errors), and protocol client tests on a scripted
  transport (`test/helpers/recording-transport.ts`) that records the routed
  query and every streamed object and replays canned replies. Live-node
  behaviour is confirmed by exercising the clients against a running node.
- The published surface is validated by `npm run verify:pkg` (publint) plus a
  packed-tarball ESM/CJS/`.d.ts` consumer smoke.
