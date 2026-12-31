# astral-js

A browser JavaScript client — with TypeScript typings — for **astrald**, the
node daemon of the [Astral Network](https://github.com/astralp2p/astral-docs).
It talks to a local node over the **apphost WebSocket** using the
`astral.json.v1` protocol, so web apps can route queries through the node, serve
inbound queries for identities they own, resolve aliases, sign data, and fetch
objects.

- **Browser-first.** Uses the global `WebSocket`; on Node 22+ that's built in,
  on older Node add the optional [`ws`](https://www.npmjs.com/package/ws) package.
- **TypeScript-authored, JavaScript-consumed.** Ships compiled ESM + CommonJS
  with bundled `.d.ts`, so plain-JS projects get full editor autocomplete with no
  TypeScript toolchain.
- **JSON over WebSocket only, for now.** A native IPC transport (Node unix/tcp)
  is a future addition; the API is built on a transport seam so it slots in
  without breaking changes.

## Install

```sh
npm install astral-js
# Node 18–21 only (no global WebSocket): also
npm install ws
```

```js
// Node < 22: install the global WebSocket before connecting
import { WebSocket } from 'ws';
globalThis.WebSocket = WebSocket;
```

## Connect and query

`connect()` handshakes with the node and returns a `Host`. Each query opens its
own short-lived WebSocket and streams `{ type, value }` objects until end-of-stream.

```js
import { connect } from 'astral-js';

const host = await connect('ws://127.0.0.1:8624/.ws', { token: '…' });
console.log('connected to', host.alias, host.identity);

const stream = await host.query('objects.search', { args: { q: 'invoice' } });
for await (const { type, value } of stream) {
  console.log(type, value);
}
```

For single-result queries there are helpers on `Host`:

```js
const objs = await host.call('dir.get_alias', { args: { identity: id } }); // AstralObject[]
const one = await host.callOne('dir.resolve', { args: { identity: 'alice' } }); // first value
```

## Serve inbound queries

Register a handler for an identity you own. For each inbound query you get an
`IncomingQuery` to `accept()` (returning a responder stream) or `reject(code)`.
You have ~5 seconds to respond.

```js
const reg = await host.register(host.guestID, async (q) => {
  console.log('incoming', q.caller, '→', q.query, q.params);

  if (q.query.startsWith('forbidden')) return q.reject(1);

  const stream = await q.accept();
  stream.send({ type: 'string8', value: 'hello, ' + q.caller });
  stream.send({ type: 'eos', value: null });
  stream.close();
});

// later
reg.unregister();
```

## Protocol clients

Each protocol has a small typed client that wraps `Host`, imported from its own
subpath.

```js
import { Dir } from 'astral-js/api/dir';
import { Crypto } from 'astral-js/api/crypto';
import { Tree } from 'astral-js/api/tree';
import { Objects } from 'astral-js/api/objects';
import { Apphost } from 'astral-js/api/apphost';
import { Sys } from 'astral-js/api/sys';
import { User } from 'astral-js/api/user';
import { Vfs, readClause, ref } from 'astral-js/api/vfs';

const dir = new Dir(host);
const id = await dir.resolve('alice'); // Identity
const alias = await dir.getAlias(id); // 'alice' or ''
await dir.setAlias(id, 'alice'); // '' clears it

const crypto = new Crypto(host);
const key = await crypto.publicKey(); // 'scheme:hex'
const sig = await crypto.signText('hello'); // 'scheme:base64'
const ok = await crypto.verifyTextSignature('hello', sig, key); // boolean
const hsig = await crypto.signHash(digestHex); // 'asn1:base64'
const hok = await crypto.verifyHashSignature(digestHex, hsig, key); // boolean

const tree = new Tree(host);
const value = await tree.get('/net/alias'); // AstralObject
await tree.set('/net/alias', { type: 'string8', value: 'alice' }); // write
for await (const name of await tree.list('/net')) console.log(name);
await tree.delete('/net/alias');

const objects = new Objects(host);
const has = await objects.contains('local', id); // boolean; repo is required
const probe = await objects.probe(id); // AstralObject, value { Type, Repo, Mime, Time, ObjectID }
for await (const holder of await objects.find(id)) console.log(holder);
const repos = await objects.repositories(); // [{ Name, Label, Free, Kind, Children, Concurrent }]

// Define your own object type, then store/read instances of it.
await objects.registerBlueprint({
  type: 'app.message',
  fields: [
    { name: 'Author', spec: { kind: 'primitive', primitiveType: 'identity' } },
    { name: 'Body', spec: { kind: 'primitive', primitiveType: 'string16' } },
  ],
});
const bp = await objects.getBlueprint('app.message'); // Blueprint

// A fresh node appoints its manager first; user.info reports the node state.
const { State } = await new User(host).info(); // 'fresh' | 'unclaimed' | 'claimed'
const manager = await new Sys(host).registerManager({ name: 'control-plane' });

// Register as an app (anonymous host). The app holds the hosting contract the
// node issues it, which carries the hosted identity role and nothing else.
const apphost = new Apphost(host);
const { Token } = await apphost.register({ name: 'My App', icon: pngBase64 }); // icon is optional

// Reconnect with the token and ask the swarm for an action. The clauses stream
// to the node; the call waits (up to the request's 1 hour) for the contract.
const app = new Apphost(await connect(url, { token: Token }));
const { requestId, answers, contract } = await app.requestContract(
  ['mod.objects.read_object_action'],
  { onProgress: (o) => console.log(o.type) }, // request ID, then each answer
);

// Ask the swarm for a yes or no about something; returns the request's entry ID.
await app.raiseAppRequest(subjectIdentity, 'share-list');

// Bring a node into the swarm, or join one, with powers besides the Membership.
await new User(host).adopt(node, { powers: ['manage_user_data'] });
await new User(host).join(carrier, { powers: ['manage_user_data'] });

// The caller's VFSes. An op that names no VFS acts on the caller's `default`
// one; `name` picks another VFS of the same identity.
const vfs = new Vfs(host);
await vfs.write('/notes/a.txt', 'hello\n'); // EntryValue; bytes or async chunks also work
const entries = await vfs.ls('/notes'); // [{ Name, ID, Flags, ModTime, CreationTime }]
const info = await vfs.statfs({ name: 'photos' }); // InfoValue, with the identity's limits
// A clause that reads one named VFS of `owner` and no other VFS of it.
await app.requestContract([readClause([ref(owner, 'photos')])]);
```

Astrald master keeps no node-local grants. An app asks for actions with
`requestContract`, and a node answers the requests in SwarmState with
`user.answer_request`. A clause (`mod.auth.clause`, `{ Type, Constraints,
Delegation }`) names an action or, at `Delegation` 0, a role; it grants only
when the walk of authority reaches a chain root, so ask for what the swarm can
give an app (reads of objects and of a VFS). A refused clause answers
`invalid clause: <type>: <detail>`.

## Primitives

The wire primitives live at `astral-js/astral` (and are re-exported from the
root): the `AstralObject` `{ type, value }` model and its constructors, the
identity / object-id / nonce / zone string types, and the error hierarchy.
An object id decodes into its 8-byte size and 32-byte sha256 digest — the
digest `crypto.sign_hash` takes — and encodes back to the same string.

```js
import { obj, ack, eos, parseIdentity, buildQueryString } from 'astral-js/astral';
import { decodeObjectID, encodeObjectID } from 'astral-js/astral';

const { size, hash } = decodeObjectID('data1…');
encodeObjectID({ size, hash }); // the same 'data1…' string
```

## Errors

```js
import {
  connect,
  ConnectError,
  AuthError,
  QueryRejected,
  RouteNotFound,
  RemoteError,
} from 'astral-js';

try {
  const host = await connect(url, { token: 'wrong' });
} catch (e) {
  if (e instanceof AuthError) console.warn('bad token');
  else if (e instanceof ConnectError) console.warn('cannot reach the node');
  else throw e;
}
```

`QueryRejected` (with a numeric `.code`) and `RouteNotFound` come from `host.query`;
`RemoteError` is thrown by `host.call`/`callOne` when the responder streams an error.

## Package layout

```
astral-js            → convenience entry: connect + the wire primitives
astral-js/astral     → wire primitives (AstralObject, Identity, ObjectID, Zone, errors, …)
astral-js/apphost    → the apphost WebSocket client lib (connect, Host, Stream, register, IncomingQuery, …)
astral-js/api/dir    → Dir
astral-js/api/crypto → Crypto
astral-js/api/tree   → Tree
astral-js/api/objects→ Objects
astral-js/api/user   → User      (swarm membership)
astral-js/api/auth   → Auth      (permission contracts)
astral-js/api/services→ Services (advertise and discover services)
astral-js/api/vfs    → Vfs       (named VFSes: folders and files)
```

The three layers mirror astral-go's `astral` / `lib/apphost` / `api/<p>` split:
primitives, the WebSocket transport lib, and the protocol clients. Most apps
`import { connect } from 'astral-js'`; import from `astral-js/apphost` when you
need the fuller apphost surface (the `Host`/`Stream` types, message types, or the
transport).

Runnable examples are in [`examples/`](./examples). AI-assistant context for
building on the SDK is in [`.ai/README.md`](./.ai/README.md) (see also
[`CLAUDE.md`](./CLAUDE.md)); the protocol specification is the `.ai/system`
submodule ([astral-docs](https://github.com/astralp2p/astral-docs)).

## Status & caveats

`astral.json.v1` over WebSocket only. Not yet implemented (needs the future IPC
transport or is otherwise deferred): `objects.read` and `vfs.read` (raw bytes)
and the advanced protocol ops. `vfs.write` sends its `blob` chunks, which JSON
cannot carry, as text-encoding lines on a query with `in=text`. A few wire shapes are inherited from the
Python reference client and marked in the source as needing confirmation against
a live node (`crypto.public_key`, `crypto.verify_text_signature`,
`objects.contains`).

## Verified against

astrald **0254e00c + astral-go 95921c24 (astrald PR #836)**, with the protocol
pages of astral-docs **69e02c5f**, on 2026-12-18. The op clients are checked
against their astral-docs op pages, the request shapes against `json.Marshal`
output of astral-go 95921c24 (regenerated at that revision: no change), and
a live round trip against a running node of that revision passes (below).

On 2026-12-31 the op names, their arguments, the typed values and the refusal
texts were checked again, against astral-docs **2e5f37c2**, the revision
`.ai/system` pins.

The live round trip also passes against a two-node swarm of astrald **5618be30**
on 2026-12-31. It needs that astrald or a later one: an earlier node keeps
SwarmState in its VFS `default`, not in the VFS `swarmstate`.

### Live check

[`test/live.test.ts`](./test/live.test.ts) runs against a claimed astrald and
is skipped unless the environment names one:

```sh
ASTRAL_LIVE_ENDPOINT=ws://127.0.0.1:8624/.ws \
ASTRAL_LIVE_USER_TOKEN=<a token of the User> \
ASTRAL_LIVE_NODE_TOKEN=<the node's own token> \
npx vitest run test/live.test.ts
```

The node must hold the User key, and its apphost HTTP listener (`bind_http` in
`apphost.yaml`) must be on, since that serves the `/.ws` endpoint. It

1. reads the SwarmState: `user.swarm_status` for the members, then every entry
   of the node's VFS `swarmstate` (`Vfs.ls` with the name `SWARM_STATE_VFS`,
   `objects.load`), decoding a membership contract and a join request;
2. registers an app (`Apphost.register`), asks for
   `mod.objects.read_object_action` (`Apphost.requestContract`) while the User
   approves with `user.answer_request?as=user`, and checks the signed contract
   that comes back;
3. lists the requests (`user.swarm_requests?all=true`) and the stored contracts
   and finds the request and the contract of step 2.

The client has no binding for `user.swarm_requests`, `user.answer_request` or
`objects.load`, so those go through raw `Host.call`.

## License

MIT — see [LICENSE](./LICENSE).
