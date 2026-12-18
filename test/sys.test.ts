import { describe, expect, it } from 'vitest';
import { Host } from '../src/apphost/index.js';
import type { Transport } from '../src/apphost/session.js';
import { parseIdentity, type AstralObject } from '../src/astral/index.js';
import { ProtocolError, RemoteError } from '../src/astral/errors.js';
import * as sysApi from '../src/api/sys/index.js';
import { Ops, Refusals, Sys, Types } from '../src/api/sys/index.js';
import * as apphost from '../src/api/apphost/index.js';
import { GUEST, NODE, recordingTransport } from './helpers/recording-transport.js';

const MINTED = parseIdentity('03' + 'd'.repeat(64));

const TOKEN = {
  Identity: MINTED,
  Token: 'b9c2e1a3d4f5867a',
  ExpiresAt: '2036-05-25T12:00:00+02:00',
};

const TOKEN_REPLY: AstralObject = { type: 'apphost.access_token', value: { ...TOKEN } };

function sysOn(transport: Transport): Sys {
  return new Sys(new Host(transport, NODE, 'node', GUEST));
}

describe('sys consts', () => {
  it('names the sys op and wire types', () => {
    expect(Ops.registerManager).toBe('sys.register_manager');
    expect(Types.registerManagerRequest).toBe('mod.sys.register_manager_request');
  });

  it('leaves no policy surface in sys', () => {
    expect(sysApi).not.toHaveProperty('Policies');
    expect(Types).not.toHaveProperty('policyBinding');
    expect(Refusals.policiesRemoved).toBe('policies are removed: send no Policies');
  });

  it('leaves no manager appointment in apphost', () => {
    expect(apphost.Ops).not.toHaveProperty('registerManager');
    expect(apphost.Types).not.toHaveProperty('registerManagerRequest');
    expect(apphost.Types).not.toHaveProperty('policyBinding');
    expect(apphost.Refusals).not.toHaveProperty('notFresh');
    expect(apphost).not.toHaveProperty('Policies');
    expect(apphost.Apphost.prototype).not.toHaveProperty('registerManager');
  });
});

describe('Sys.registerManager', () => {
  it('streams one register_manager_request and returns the manager token', async () => {
    const { transport, routed, streamed, closes } = recordingTransport([TOKEN_REPLY]);

    const token = await sysOn(transport).registerManager({
      name: 'control-plane',
      contractClauses: ['mod.vfs.read_action'],
    });

    expect(token).toEqual(TOKEN);
    expect(routed[0]!.Query).toBe('sys.register_manager');
    expect(streamed).toEqual([
      {
        type: 'mod.sys.register_manager_request',
        value: {
          Name: 'control-plane',
          ContractPermits: [{ Type: 'mod.vfs.read_action', Constraints: null, Delegation: 0 }],
          Policies: [],
        },
      },
    ]);
    expect(closes()).toBe(1);
  });

  it('streams an empty request for a bare registerManager()', async () => {
    const { transport, streamed } = recordingTransport([TOKEN_REPLY]);

    await sysOn(transport).registerManager();

    expect(streamed).toEqual([
      {
        type: 'mod.sys.register_manager_request',
        value: { Name: '', ContractPermits: [], Policies: [] },
      },
    ]);
  });

  it('sends exactly Name, ContractPermits and an empty Policies', async () => {
    const { transport, streamed } = recordingTransport([TOKEN_REPLY]);

    await sysOn(transport).registerManager({
      name: 'x',
      // Callers written for an older version may still pass these.
      ...({ vfs: false, evaluator: false, permits: ['a.b'], policies: [{}] } as object),
    });

    expect(Object.keys(streamed[0]!.value as object).sort()).toEqual([
      'ContractPermits',
      'Name',
      'Policies',
    ]);
    expect((streamed[0]!.value as { Policies: unknown[] }).Policies).toEqual([]);
  });

  it('refuses a malformed clause before routing', async () => {
    const { transport, routed } = recordingTransport([TOKEN_REPLY]);

    await expect(sysOn(transport).registerManager({ contractClauses: [''] })).rejects.toThrow(
      TypeError,
    );
    expect(routed).toHaveLength(0);
  });

  it.each([
    'invalid clause: mod.user.swarm_member_role: a role is not requestable',
    'invalid clause: missing type',
    'policies are removed: send no Policies',
  ])('surfaces %s as a RemoteError', async (message) => {
    const { transport, closes } = recordingTransport([{ type: 'error_message', value: message }]);

    await expect(sysOn(transport).registerManager()).rejects.toThrow(new RemoteError(message));
    expect(closes()).toBe(1);
  });

  it('surfaces node is not fresh as a RemoteError', async () => {
    const { transport, closes } = recordingTransport([
      { type: 'error_message', value: 'node is not fresh' },
    ]);

    await expect(sysOn(transport).registerManager()).rejects.toThrow(
      new RemoteError(Refusals.notFresh),
    );
    expect(Refusals.notFresh).toBe('node is not fresh');
    expect(closes()).toBe(1);
  });

  it('refuses a stream that ends without a token', async () => {
    const { transport } = recordingTransport([]);

    await expect(sysOn(transport).registerManager()).rejects.toThrow(
      new ProtocolError('sys.register_manager returned no access token'),
    );
  });
});
