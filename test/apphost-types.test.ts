import { describe, expect, it } from 'vitest';
import { Host } from '../src/apphost/index.js';
import type { Transport } from '../src/apphost/session.js';
import { parseIdentity, type AstralObject } from '../src/astral/index.js';
import { Apphost } from '../src/api/apphost/index.js';
import { Sys } from '../src/api/sys/index.js';
import { discoveryClause } from '../src/api/services/index.js';
import { GUEST, NODE, recordingTransport } from './helpers/recording-transport.js';

// Golden JSON printed by json.Marshal through the astral-go codec at main
// 95921c24 (api/apphost RegisterRequest, api/auth Clause, api/sys
// RegisterManagerRequest). Go writes a nil Vfs or Evaluator as null; astral-js
// leaves an unset field out, which the node reads as null, so the comparison
// fills the absent fields with null.
const GO_REGISTER_REQUEST = '{"Evaluator":null,"Name":"smoke","Vfs":null}';
const GO_REGISTER_REQUEST_NO_VFS = '{"Evaluator":null,"Name":"x","Vfs":false}';
const GO_CLAUSE_PLAIN =
  '{"Constraints":null,"Delegation":0,"Type":"mod.objects.read_object_action"}';
const GO_CLAUSE_SCOPED =
  '{"Constraints":[{"Type":"mod.services.discovery_scope","Object":{"Rules":[{"Nodes":[],"Services":["inference"]}]}}],"Delegation":0,"Type":"mod.services.discover_service_action"}';
const GO_MANAGER_REQUEST =
  '{"ContractPermits":[{"Constraints":null,"Delegation":0,"Type":"mod.vfs.read_action"}],"Name":"cp","Policies":[]}';
const GO_MANAGER_REQUEST_EMPTY = '{"ContractPermits":[],"Name":"","Policies":[]}';

const IDENTITY = parseIdentity(
  '0282fee8775757cdd8fda8b220195f5b8611312cd145c5a1a3aa55df210e779b2c',
);
const TOKEN: AstralObject = {
  type: 'apphost.access_token',
  value: { Identity: IDENTITY, Token: 't', ExpiresAt: '2036-01-01T00:00:00Z' },
};
const CONTRACT: AstralObject = { type: 'mod.auth.signed_contract', value: {} };

/** A register_request value as astral-go writes it: an absent Vfs or Evaluator is null. */
const asGo = (value: unknown) => ({ Vfs: null, Evaluator: null, ...(value as object) });

/** Run `call` on a recording transport and return what it streamed. */
async function streamedBy<T>(replies: AstralObject[], call: (host: Host) => Promise<T>) {
  const { transport, streamed } = recordingTransport(replies);
  await call(new Host(transport as Transport, NODE, 'node', GUEST));
  return streamed;
}

describe('request objects match astral-go', () => {
  it('register_request with a name', async () => {
    const [sent] = await streamedBy([TOKEN], (h) => new Apphost(h).register({ name: 'smoke' }));
    expect(asGo(sent!.value)).toEqual(JSON.parse(GO_REGISTER_REQUEST));
  });

  it('register_request without a VFS', async () => {
    const [sent] = await streamedBy([TOKEN], (h) =>
      new Apphost(h).register({ name: 'x', vfs: false }),
    );
    expect(asGo(sent!.value)).toEqual(JSON.parse(GO_REGISTER_REQUEST_NO_VFS));
  });

  it('a plain clause of request_contract', async () => {
    const [sent] = await streamedBy([CONTRACT], (h) =>
      new Apphost(h).requestContract(['mod.objects.read_object_action']),
    );
    expect(sent).toEqual({ type: 'mod.auth.clause', value: JSON.parse(GO_CLAUSE_PLAIN) });
  });

  it('a scoped clause of request_contract', async () => {
    const [sent] = await streamedBy([CONTRACT], (h) =>
      new Apphost(h).requestContract([discoveryClause(['inference'])]),
    );
    expect(sent!.value).toEqual(JSON.parse(GO_CLAUSE_SCOPED));
  });

  it('register_manager_request with a clause', async () => {
    const [sent] = await streamedBy([TOKEN], (h) =>
      new Sys(h).registerManager({ name: 'cp', contractClauses: ['mod.vfs.read_action'] }),
    );
    expect(sent!.value).toEqual(JSON.parse(GO_MANAGER_REQUEST));
  });

  it('register_manager_request of a bare registerManager()', async () => {
    const [sent] = await streamedBy([TOKEN], (h) => new Sys(h).registerManager());
    expect(sent!.value).toEqual(JSON.parse(GO_MANAGER_REQUEST_EMPTY));
  });
});
