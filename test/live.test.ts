// Live interop check against a running astrald. Skipped unless the endpoint and
// both tokens are in the environment:
//
//   ASTRAL_LIVE_ENDPOINT    apphost WebSocket URL of the key node, e.g. ws://127.0.0.1:8624/.ws
//   ASTRAL_LIVE_USER_TOKEN  a token of the User on that node (answers requests as=user)
//   ASTRAL_LIVE_NODE_TOKEN  the node's own token (registers the app)
//
//   ASTRAL_LIVE_ENDPOINT=ws://127.0.0.1:8624/.ws ASTRAL_LIVE_USER_TOKEN=… \
//   ASTRAL_LIVE_NODE_TOKEN=… npx vitest run test/live.test.ts
//
// The node must be claimed, its apphost HTTP listener (`bind_http`) must be on
// so that the `/.ws` endpoint exists, and the User key must be on that node.
//
// Steps: (a) read SwarmState: the members and the entries of every kind, each
// kind decoded; (b) register an app, ask for a read of objects while the User
// approves `as=user`, read the signed contract back; (c) list the requests and
// the stored contracts and find the ones of step b.
//
// Raw queries, because the client has no binding for them: `user.swarm_requests`,
// `user.answer_request`, `vfs.ls` and `objects.load` (the SwarmState reads;
// `user.follow_swarm_state` has no op page, so the entries are read through the
// documented `vfs.ls` of `/swarmstate/<kind>` and `objects.load`).
import { describe, expect, it } from 'vitest';
import { connect } from '../src/apphost/index.js';
import type { Host } from '../src/apphost/index.js';
import type { AstralObject } from '../src/astral/index.js';
import { Apphost } from '../src/api/apphost/index.js';
import { User } from '../src/api/user/index.js';

const endpoint = process.env.ASTRAL_LIVE_ENDPOINT;
const userToken = process.env.ASTRAL_LIVE_USER_TOKEN;
const nodeToken = process.env.ASTRAL_LIVE_NODE_TOKEN;
const live = Boolean(endpoint && userToken && nodeToken);

const READ_OBJECT = 'mod.objects.read_object_action';

// The log of the run, printed at the end so the saved output reads as a report.
const log: string[] = [];
const say = (line: string) => {
  log.push(line);
  console.log(line);
};

/** One `{ Type, Object }` the node sent, as `type: value`. */
const brief = (o: AstralObject) => `${o.type} ${JSON.stringify(o.value).slice(0, 160)}`;

/** The objects of a call, an `eos` dropped. */
async function call(host: Host, op: string, args: Record<string, string | boolean> = {}) {
  return (await host.call(op, { args })).filter((o) => o.type !== 'eos');
}

/** A SwarmState entry of `host`'s node: its kind, its entry ID and the decoded object. */
interface Entry {
  kind: string;
  id: string;
  object: AstralObject;
}

async function swarmEntries(host: Host): Promise<Entry[]> {
  const node = host.identity;
  const entries: Entry[] = [];
  // The node names each folder of /swarmstate after the entry's object type
  // (`mod.user.signed_join_request`, `mod.auth.signed_contract`, …), where the
  // user protocol page says `swarmstate/<kind>/<object id>` with a
  // `mod.user.entry_kind` word. The folders are listed, not assumed.
  const kinds = (await call(host, 'vfs.ls', { vfs: String(node), path: '/swarmstate' })).map(
    (e) => (e.value as { Name: string }).Name,
  );
  for (const kind of kinds) {
    const listed = await call(host, 'vfs.ls', { vfs: String(node), path: `/swarmstate/${kind}` });
    for (const e of listed) {
      const { Name } = e.value as { Name: string };
      const [object] = await call(host, 'objects.load', { id: Name });
      expect(object, `objects.load ${Name}`).toBeDefined();
      entries.push({ kind, id: Name, object: object! });
    }
  }
  return entries;
}

/** The requests `user.swarm_requests?all=true` lists: three objects each. */
async function swarmRequests(host: Host) {
  const objs = await call(host, 'user.swarm_requests', { all: true });
  expect(objs.length % 3).toBe(0);
  const out: { id: string; status: string; request: AstralObject }[] = [];
  for (let i = 0; i < objs.length; i += 3) {
    out.push({
      id: objs[i]!.value as string,
      status: objs[i + 1]!.value as string,
      request: objs[i + 2]!,
    });
  }
  return out;
}

// The node reports an unanswered request as `open`; the request_status page
// of the docs lists `pending` and `offered` instead.
const OPEN = ['open', 'pending', 'offered'];

/** The JSON of a `mod.auth.signed_contract`, the fields the check reads. */
interface SignedContractValue {
  Contract?: {
    Issuer?: string;
    Subject?: string;
    Clauses?: { Type: string; Delegation: number }[];
    RequestID?: string;
  };
  IssuerSig?: unknown;
  SubjectSig?: unknown;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!live)('live astrald', () => {
  it('a. reads the SwarmState: members and entries', async () => {
    const host = await connect(endpoint!, { token: userToken! });
    say(`connected to ${host.alias} ${host.identity}`);

    const members = await new User(host).swarmStatus();
    say(`user.swarm_status: ${members.length} member(s)`);
    for (const m of members) say(`  member ${m.Alias} ${m.Identity} linked=${m.Linked}`);
    expect(members.length).toBeGreaterThanOrEqual(1);
    expect(members.map((m) => m.Identity)).toContain(host.identity);

    const entries = await swarmEntries(host);
    const kinds = [...new Set(entries.map((e) => e.kind))];
    say(`swarmstate entries: ${entries.length}, kinds: ${kinds.join(', ')}`);
    expect(kinds).toContain('mod.auth.signed_contract');
    expect(kinds).toContain('mod.user.signed_join_request');

    const contract = entries.find((e) => e.kind === 'mod.auth.signed_contract')!;
    say(`  ${contract.kind}/${contract.id}: ${brief(contract.object)}`);
    expect(contract.object.type).toBe('mod.auth.signed_contract');
    // A signed contract is `{ Contract: { Issuer, Subject, Clauses, … }, IssuerSig, SubjectSig }`.
    const body = contract.object.value as SignedContractValue;
    expect(typeof body.Contract?.Issuer).toBe('string');
    expect(typeof body.Contract?.Subject).toBe('string');
    expect(body.IssuerSig).toBeTruthy();

    const join = entries.find((e) => e.object.type === 'mod.user.signed_join_request');
    expect(join, 'a join request entry').toBeDefined();
    say(`  ${join!.kind}/${join!.id}: ${brief(join!.object)}`);
    const jr = join!.object.value as { JoinRequest?: { Joiner?: string } };
    expect(typeof jr.JoinRequest?.Joiner).toBe('string');
  }, 60_000);

  it('b. requests a contract, the User approves it, and the signed contract reads back', async () => {
    const nodeHost = await connect(endpoint!, { token: nodeToken! });
    const userHost = await connect(endpoint!, { token: userToken! });

    // The node holds the swarm manager role, so it approves the registration.
    const name = `astral-js live ${Date.now()}`;
    const { Identity: app, Token } = await new Apphost(nodeHost).register({
      name,
      vfs: false,
    });
    say(`apphost.register: app ${app}`);

    const appHost = await connect(endpoint!, { token: Token });
    const ask = new Apphost(appHost).requestContract([READ_OBJECT], {
      onProgress: (o) => say(`  request_contract progress: ${brief(o)}`),
    });
    ask.catch(() => undefined);

    // The User answers the open contract request of the app, as the User key.
    let answered: AstralObject | undefined;
    const deadline = Date.now() + 60_000;
    while (answered === undefined && Date.now() < deadline) {
      for (const r of await swarmRequests(userHost)) {
        const req = r.request.value as { ContractRequest?: { Identity?: string } };
        if (
          r.request.type === 'mod.user.signed_contract_request' &&
          req.ContractRequest?.Identity === app &&
          OPEN.includes(r.status)
        ) {
          const [a] = await call(userHost, 'user.answer_request', {
            id: r.id,
            answer: 'approve',
            as: 'user',
          });
          answered = a;
          say(`user.answer_request ${r.id} approve as=user: ${brief(a!)}`);
          break;
        }
      }
      if (answered === undefined) await sleep(500);
    }
    expect(answered, 'a contract request of the app to approve').toBeDefined();

    const { requestId, contract } = await ask;
    say(`request_contract: request ${requestId}`);
    say(`signed contract: ${brief(contract)}`);
    expect(contract.type).toBe('mod.auth.signed_contract');
    const c = contract.value as SignedContractValue;
    expect(c.Contract?.Subject).toBe(app);
    expect(c.Contract?.Clauses?.map((x) => x.Type)).toContain(READ_OBJECT);
    expect(c.IssuerSig).toBeTruthy();
    expect(c.SubjectSig).toBeTruthy();
    expect(c.Contract?.RequestID).toBe(requestId);

    // Handed to step c.
    process.env.ASTRAL_LIVE_LAST_APP = app;
    process.env.ASTRAL_LIVE_LAST_REQUEST = requestId!;
  }, 120_000);

  it('c. lists the requests and the contracts and finds the one of step b', async () => {
    const app = process.env.ASTRAL_LIVE_LAST_APP;
    const requestId = process.env.ASTRAL_LIVE_LAST_REQUEST;
    expect(app && requestId, 'step b ran first').toBeTruthy();

    const host = await connect(endpoint!, { token: userToken! });
    const requests = await swarmRequests(host);
    say(`user.swarm_requests all=true: ${requests.length} request(s)`);
    const mine = requests.find((r) => r.id === requestId);
    expect(mine, 'the request of step b').toBeDefined();
    say(`  request ${mine!.id} status=${mine!.status} ${brief(mine!.request)}`);
    expect(mine!.request.type).toBe('mod.user.signed_contract_request');
    expect(mine!.status).toBe('fulfilled');

    const entries = await swarmEntries(host);
    const contracts = entries.filter((e) => e.kind === 'mod.auth.signed_contract');
    say(`swarmstate contracts: ${contracts.length}`);
    const stored = contracts.filter(
      (e) => (e.object.value as SignedContractValue).Contract?.RequestID === requestId,
    );
    for (const e of stored) say(`  ${e.kind}/${e.id}: ${brief(e.object)}`);
    expect(stored.length).toBeGreaterThanOrEqual(1);
    const full = stored.find((e) => {
      const v = e.object.value as SignedContractValue;
      return v.Contract?.Subject === app && v.IssuerSig && v.SubjectSig;
    });
    expect(full, 'a stored contract of the app with both signatures').toBeDefined();
  }, 60_000);
});
