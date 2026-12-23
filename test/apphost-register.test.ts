import { describe, expect, it } from 'vitest';
import { Host } from '../src/apphost/index.js';
import type { Transport } from '../src/apphost/session.js';
import { parseIdentity, type AstralObject } from '../src/astral/index.js';
import { ProtocolError, QueryRejected, RemoteError } from '../src/astral/errors.js';
import { Apphost } from '../src/api/apphost/index.js';
import { GUEST, NODE, recordingTransport } from './helpers/recording-transport.js';

const MINTED = parseIdentity('03' + 'd'.repeat(64));

const TOKEN = {
  Identity: MINTED,
  Token: 'b9c2e1a3d4f5867a',
  ExpiresAt: '2036-05-25T12:00:00+02:00',
};

const TOKEN_REPLY: AstralObject = { type: 'apphost.access_token', value: { ...TOKEN } };

function apphostOn(transport: Transport): Apphost {
  return new Apphost(new Host(transport, NODE, 'node', GUEST));
}

describe('Apphost.register', () => {
  it('returns the minted credentials', async () => {
    const { transport, closes } = recordingTransport([TOKEN_REPLY]);

    await expect(apphostOn(transport).register()).resolves.toEqual(TOKEN);
    expect(closes()).toBe(1);
  });

  it.each([
    ['no options', undefined],
    ['a name', { name: 'x' }],
    ['an icon', { icon: 'aWNvbg==' }],
  ])('sends a bare apphost.register query for %s', async (_, opts) => {
    const { transport, routed, closes } = recordingTransport([TOKEN_REPLY]);

    await apphostOn(transport).register(opts);

    expect(routed[0]!.Query).toBe('apphost.register');
    expect(closes()).toBe(1);
  });

  it('streams one empty register_request and no eos for a bare register()', async () => {
    const { transport, streamed, closes } = recordingTransport([TOKEN_REPLY]);

    await apphostOn(transport).register();

    expect(streamed).toEqual([
      {
        type: 'mod.apphost.register_request',
        value: { Name: '', Icon: '' },
      },
    ]);
    expect(closes()).toBe(1);
  });

  it('sends name as Name and icon as Icon', async () => {
    const { transport, streamed, closes } = recordingTransport([TOKEN_REPLY]);

    await apphostOn(transport).register({ name: 'My App', icon: 'aWNvbg==' });

    expect(streamed[0]!.value).toEqual({ Name: 'My App', Icon: 'aWNvbg==' });
    expect(closes()).toBe(1);
  });

  it('sends exactly the register_request fields: no Vfs, Evaluator or permits', async () => {
    const { transport, streamed, closes } = recordingTransport([TOKEN_REPLY]);

    await apphostOn(transport).register({
      name: 'x',
      // A caller written for an older version may still pass these.
      ...({ vfs: true, evaluator: true, permits: ['a.b'], contractPermits: ['c.d'] } as object),
    });

    expect(Object.keys(streamed[0]!.value as object).sort()).toEqual(['Icon', 'Name']);
    expect(closes()).toBe(1);
  });

  it('surfaces a declined registration as a RemoteError', async () => {
    const { transport, closes } = recordingTransport([
      { type: 'error_message', value: 'registration declined' },
    ]);

    const err = await apphostOn(transport)
      .register()
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(RemoteError);
    expect((err as Error).message).toBe('registration declined');
    expect(closes()).toBe(1);
  });

  it('refuses a stream that ends without a token', async () => {
    const { transport, closes } = recordingTransport([]);

    await expect(apphostOn(transport).register()).rejects.toThrow(ProtocolError);
    expect(closes()).toBe(1);
  });

  it('refuses a foreign reply type', async () => {
    const { transport, closes } = recordingTransport([{ type: 'string8', value: 'x' }]);

    await expect(apphostOn(transport).register()).rejects.toThrow(ProtocolError);
    expect(closes()).toBe(1);
  });

  it('surfaces a query_rejected as a QueryRejected', async () => {
    const { transport, closes } = recordingTransport([], 1);

    await expect(apphostOn(transport).register()).rejects.toThrow(QueryRejected);
    expect(closes()).toBe(1);
  });
});
