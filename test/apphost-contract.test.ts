import { describe, expect, it } from 'vitest';
import { Host } from '../src/apphost/index.js';
import type { Transport } from '../src/apphost/session.js';
import { type AstralObject } from '../src/astral/index.js';
import { ProtocolError, QueryRejected, RemoteError } from '../src/astral/errors.js';
import { Apphost, Ops, RequestAnswerTypes, Types } from '../src/api/apphost/index.js';
import { discoveryClause } from '../src/api/services/index.js';
import { GUEST, NODE, recordingTransport } from './helpers/recording-transport.js';

const REQUEST_ID = 'data1' + 'a'.repeat(50);
const ID_OBJECT: AstralObject = { type: 'object_id.sha256', value: REQUEST_ID };
const CONTRACT: AstralObject = {
  type: 'mod.auth.signed_contract',
  value: { Contract: { Clauses: [{ Type: 'mod.objects.read_object_action', Delegation: 0 }] } },
};
const DECLINE: AstralObject = { type: 'mod.user.signed_decline', value: { Decline: {} } };
const APPROVAL: AstralObject = { type: 'mod.user.signed_approval', value: { Approval: {} } };
const READ = 'mod.objects.read_object_action';

function apphostOn(transport: Transport): Apphost {
  return new Apphost(new Host(transport, NODE, 'node', GUEST));
}

const err = (message: string): AstralObject => ({ type: 'error_message', value: message });

describe('apphost consts', () => {
  it('names the ops and no removed grant op', () => {
    expect(Ops).toEqual({
      register: 'apphost.register',
      requestContract: 'apphost.request_contract',
      raiseAppRequest: 'apphost.raise_app_request',
    });
    expect(RequestAnswerTypes).toEqual({
      signedApproval: 'mod.user.signed_approval',
      signedDecline: 'mod.user.signed_decline',
      signedContractProposal: 'mod.user.signed_contract_proposal',
      contractSignature: 'mod.user.contract_signature',
    });
    expect(Types).not.toHaveProperty('grant');
    expect(Apphost.prototype).not.toHaveProperty('grant');
    expect(Apphost.prototype).not.toHaveProperty('requestGrant');
    expect(Apphost.prototype).not.toHaveProperty('listGrants');
    expect(Apphost.prototype).not.toHaveProperty('revoke');
  });
});

describe('Apphost.requestContract', () => {
  it('streams one mod.auth.clause per clause, then eos, on a query with no arguments', async () => {
    const { transport, routed, streamed, closes } = recordingTransport([CONTRACT]);

    await apphostOn(transport).requestContract([
      READ,
      { Type: 'mod.vfs.read_action', Constraints: null, Delegation: 3 },
    ]);

    expect(routed[0]!.Query).toBe('apphost.request_contract');
    expect(streamed).toEqual([
      {
        type: 'mod.auth.clause',
        value: { Type: READ, Constraints: null, Delegation: 0 },
      },
      {
        type: 'mod.auth.clause',
        value: { Type: 'mod.vfs.read_action', Constraints: null, Delegation: 3 },
      },
      { type: 'eos', value: null },
    ]);
    expect(closes()).toBe(1);
  });

  it('passes a constrained clause through intact', async () => {
    const { transport, streamed } = recordingTransport([CONTRACT]);
    const scoped = discoveryClause(['inference']);

    await apphostOn(transport).requestContract([scoped]);

    expect(streamed[0]!.value).toEqual(scoped);
  });

  it('returns a live chain at once, with no request ID', async () => {
    const { transport } = recordingTransport([CONTRACT]);
    const progress: AstralObject[] = [];

    const result = await apphostOn(transport).requestContract([READ], {
      onProgress: (o) => progress.push(o),
    });

    expect(result).toEqual({ requestId: null, answers: [], contract: CONTRACT });
    expect(progress).toEqual([]);
  });

  it('returns the request ID, every answer and the contract of a filed request', async () => {
    const { transport, closes } = recordingTransport([ID_OBJECT, DECLINE, APPROVAL, CONTRACT]);
    const progress: AstralObject[] = [];

    const result = await apphostOn(transport).requestContract([READ], {
      onProgress: (o) => progress.push(o),
    });

    expect(result.requestId).toBe(REQUEST_ID);
    expect(result.answers).toEqual([DECLINE, APPROVAL]);
    expect(result.contract).toEqual(CONTRACT);
    expect(progress).toEqual([ID_OBJECT, DECLINE, APPROVAL]);
    expect(closes()).toBe(1);
  });

  it('does not end the wait on a decline', async () => {
    const { transport } = recordingTransport([ID_OBJECT, DECLINE, CONTRACT]);

    await expect(apphostOn(transport).requestContract([READ])).resolves.toMatchObject({
      answers: [DECLINE],
      contract: CONTRACT,
    });
  });

  it.each([
    'invalid clause: mod.user.swarm_member_role: a role is not requestable',
    'invalid clause: x.y: unknown type',
    'invalid clause: x.y: takes no constraints',
    'invalid clause: missing type',
    'not permitted',
    'this node has no user',
    'origin not allowed: network',
    'too many open contract requests',
    'no permits asked',
  ])('surfaces %s as a RemoteError', async (message) => {
    const { transport, closes } = recordingTransport([err(message)]);

    await expect(apphostOn(transport).requestContract([READ])).rejects.toThrow(
      new RemoteError(message),
    );
    expect(closes()).toBe(1);
  });

  it('surfaces request expired after the request ID as a RemoteError', async () => {
    const { transport } = recordingTransport([ID_OBJECT, err('request expired')]);

    await expect(apphostOn(transport).requestContract([READ])).rejects.toThrow(
      new RemoteError('request expired'),
    );
  });

  it('refuses an empty list and a malformed clause before routing', async () => {
    const { transport, routed } = recordingTransport([CONTRACT]);
    const apphost = apphostOn(transport);

    await expect(apphost.requestContract([])).rejects.toThrow(TypeError);
    await expect(apphost.requestContract([''])).rejects.toThrow(TypeError);
    expect(routed).toHaveLength(0);
  });

  it('refuses an object the op does not define, or a stream with no contract', async () => {
    const foreign = recordingTransport([{ type: 'string8', value: 'x' }]);
    await expect(apphostOn(foreign.transport).requestContract([READ])).rejects.toBeInstanceOf(
      ProtocolError,
    );

    const answerFirst = recordingTransport([DECLINE, CONTRACT]);
    await expect(apphostOn(answerFirst.transport).requestContract([READ])).rejects.toBeInstanceOf(
      ProtocolError,
    );

    const badId = recordingTransport([{ type: 'object_id.sha256', value: 7 }, CONTRACT]);
    await expect(apphostOn(badId.transport).requestContract([READ])).rejects.toBeInstanceOf(
      ProtocolError,
    );

    const none = recordingTransport([ID_OBJECT, DECLINE]);
    await expect(apphostOn(none.transport).requestContract([READ])).rejects.toThrow(
      new ProtocolError('apphost.request_contract returned no contract'),
    );
  });

  it('rejects with the reason of an already aborted signal, routing nothing', async () => {
    const { transport, routed } = recordingTransport([CONTRACT]);
    const pre = new AbortController();
    pre.abort(new Error('stop'));

    await expect(
      apphostOn(transport).requestContract([READ], { signal: pre.signal }),
    ).rejects.toThrow('stop');
    expect(routed).toHaveLength(0);
  });

  it('surfaces a query_rejected as a QueryRejected', async () => {
    const { transport } = recordingTransport([], 1);

    await expect(apphostOn(transport).requestContract([READ])).rejects.toThrow(QueryRejected);
  });
});

describe('Apphost.raiseAppRequest', () => {
  const SUBJECT = '03' + 'b'.repeat(64);

  it('sends subject and intent as arguments and returns the entry ID', async () => {
    const { transport, routed, streamed } = recordingTransport([ID_OBJECT]);

    const id = await apphostOn(transport).raiseAppRequest(SUBJECT, 'share-list');

    expect(routed[0]!.Query).toBe(`apphost.raise_app_request?subject=${SUBJECT}&intent=share-list`);
    expect(streamed).toEqual([]);
    expect(id).toBe(REQUEST_ID);
  });

  it('sends a name as subject and encodes an intent with spaces', async () => {
    const { transport, routed } = recordingTransport([ID_OBJECT]);

    await apphostOn(transport).raiseAppRequest('laptop', 'share the list');

    expect(routed[0]!.Query).toBe(
      'apphost.raise_app_request?subject=laptop&intent=share%20the%20list',
    );
  });

  it.each([
    ['an empty intent', 'laptop', ''],
    ['an intent over 64 bytes', 'laptop', 'a'.repeat(65)],
    ['an intent with a non-ASCII byte', 'laptop', 'café'],
    ['an intent with a control byte', 'laptop', 'a\nb'],
    ['an empty subject', '', 'share-list'],
  ])('refuses %s before routing', async (_, subject, intent) => {
    const { transport, routed } = recordingTransport([ID_OBJECT]);

    await expect(apphostOn(transport).raiseAppRequest(subject, intent)).rejects.toThrow(TypeError);
    expect(routed).toHaveLength(0);
  });

  it('accepts an intent of exactly 64 printable ASCII bytes', async () => {
    const { transport } = recordingTransport([ID_OBJECT]);

    await expect(apphostOn(transport).raiseAppRequest(SUBJECT, 'a'.repeat(64))).resolves.toBe(
      REQUEST_ID,
    );
  });

  it.each([
    'not permitted',
    'this node has no user',
    'invalid app request',
    'too many open app requests',
    'origin not allowed: network',
  ])('surfaces %s as a RemoteError', async (message) => {
    const { transport } = recordingTransport([err(message)]);

    await expect(apphostOn(transport).raiseAppRequest(SUBJECT, 'x')).rejects.toThrow(
      new RemoteError(message),
    );
  });

  it('refuses a reply that is no object ID, or none', async () => {
    const foreign = recordingTransport([{ type: 'ack', value: null }]);
    await expect(apphostOn(foreign.transport).raiseAppRequest(SUBJECT, 'x')).rejects.toBeInstanceOf(
      ProtocolError,
    );

    const none = recordingTransport([]);
    await expect(apphostOn(none.transport).raiseAppRequest(SUBJECT, 'x')).rejects.toThrow(
      new ProtocolError('apphost.raise_app_request returned no request ID'),
    );
  });
});
