import { describe, expect, it } from 'vitest';
import { Host, MessageTypes } from '../src/apphost/index.js';
import { Receiver } from '../src/apphost/receiver.js';
import type { Session, Transport } from '../src/apphost/session.js';
import type { WebSocketLike } from '../src/apphost/transport.js';
import { ANYONE_KEY, parseIdentity, type AstralObject } from '../src/astral/index.js';
import { ProtocolError, RemoteError } from '../src/astral/errors.js';
import { toClause } from '../src/api/auth/index.js';
import {
  DEFAULT_NAME,
  FLAG_FOLDER,
  MAX_NAME_LEN,
  Ops,
  Refusals,
  Types,
  Vfs,
  WRITE_CHUNK_SIZE,
  isFolder,
  isValidName,
  readClause,
  ref,
  validateName,
  writeClause,
  type EntryValue,
  type InfoValue,
  type NameOptions,
  type ReadActionValue,
  type ManageActionValue,
} from '../src/api/vfs/index.js';
import { GUEST, NODE, recordingTransport } from './helpers/recording-transport.js';

const V = parseIdentity('02' + 'b'.repeat(64));
const W = parseIdentity('03' + 'e'.repeat(64));

const ENTRY: EntryValue = {
  Name: 'a.txt',
  ID: 'data1csrtss41fiq9bbso9hftnd77uwo5su68na7xgueefbin7bdxpxod' as EntryValue['ID'],
  Flags: 0,
  ModTime: '2026-11-13T09:12:44.123456789Z',
  CreationTime: '2026-11-13T08:30:05.555555555Z',
};

const INFO: InfoValue = {
  VFS: V,
  Name: 'photos',
  Root: 'data1fysiashf4okmwa1g9o54m3h41m1i6xgjt39as4ws39q5hfyxuo8iq' as InfoValue['Root'],
  Usage: 12,
  Quota: 1073741824,
  Inodes: 3,
  InodeLimit: 1000000,
  Evaluator: '',
  VFSUsage: 6,
  VFSInodes: 1,
  VFSCount: 2,
  VFSLimit: 16,
};

const ACK: AstralObject = { type: 'ack', value: null };
const ENTRY_REPLY: AstralObject = { type: 'mod.vfs.entry', value: { ...ENTRY } };
const INFO_REPLY: AstralObject = { type: 'mod.vfs.info', value: { ...INFO } };

function vfsOn(transport: Transport): Vfs {
  return new Vfs(new Host(transport, NODE, 'node', GUEST));
}

/** The bytes a `#[]:<base64>` line carries. */
function blobBytes(line: string): Uint8Array {
  expect(line.startsWith('#[]:')).toBe(true);
  expect(line.endsWith('\n')).toBe(true);
  return Uint8Array.from(atob(line.slice(4, -1)), (c) => c.charCodeAt(0));
}

describe('vfs consts', () => {
  it('names the vfs ops, with no vfs.set_identity_quota', () => {
    expect(Ops).toEqual({
      volumes: 'vfs.volumes',
      create: 'vfs.create',
      setQuota: 'vfs.set_quota',
      setEvaluator: 'vfs.set_evaluator',
      ls: 'vfs.ls',
      stat: 'vfs.stat',
      statfs: 'vfs.statfs',
      read: 'vfs.read',
      write: 'vfs.write',
      mkdir: 'vfs.mkdir',
      move: 'vfs.move',
      remove: 'vfs.remove',
      touch: 'vfs.touch',
      chtimes: 'vfs.chtimes',
      authorize: 'vfs.authorize',
    });
  });

  it('names the wire types, the default name and the folder bit', () => {
    expect(Types.entry).toBe('mod.vfs.entry');
    expect(Types.info).toBe('mod.vfs.info');
    expect(Types.readAction).toBe('mod.vfs.read_action');
    expect(Types.writeAction).toBe('mod.vfs.write_action');
    expect(Types.manageAction).toBe('mod.vfs.manage_action');
    expect(Types.ref).toBe('mod.vfs.ref');
    expect(Types.commitMsg).toBe('mod.objects.commit_msg');
    expect(DEFAULT_NAME).toBe('default');
    expect(MAX_NAME_LEN).toBe(255);
    expect(FLAG_FOLDER).toBe(1);
  });

  it('lists the vfs refusals, invalid name and no vfses left included', () => {
    expect(Refusals.invalidName).toBe('invalid name');
    expect(Refusals.noSuchVfs).toBe('no such vfs');
    expect(Refusals.quotaExceeded).toBe('quota exceeded');
    expect(Refusals.noInodesLeft).toBe('no inodes left');
    expect(Refusals.noVfsesLeft).toBe('no vfses left');
    expect(Object.values(Refusals)).toHaveLength(15);
  });

  it('has no method for vfs.read, vfs.authorize or vfs.set_identity_quota', () => {
    expect(Vfs.prototype).not.toHaveProperty('read');
    expect(Vfs.prototype).not.toHaveProperty('authorize');
    expect(Vfs.prototype).not.toHaveProperty('setIdentityQuota');
  });
});

describe('vfs names', () => {
  it.each([
    ['default'],
    ['photos'],
    ['a.b'],
    ['...'],
    ['é'.repeat(127)],
    ['x'.repeat(MAX_NAME_LEN)],
    ['😀'],
  ])('accepts %j', (name) => {
    expect(isValidName(name)).toBe(true);
    expect(validateName(name)).toBe(name);
  });

  it.each([
    ['empty', ''],
    ['dot', '.'],
    ['dot dot', '..'],
    ['a slash', 'a/b'],
    ['a NUL', 'a\0b'],
    ['256 bytes', 'x'.repeat(MAX_NAME_LEN + 1)],
    ['256 bytes of two-byte characters', 'é'.repeat(128)],
    ['a lone surrogate', 'a\uD800b'],
  ])('refuses %s', (_, name) => {
    expect(isValidName(name)).toBe(false);
    expect(() => validateName(name)).toThrow(TypeError);
  });
});

describe('mod.vfs.ref and VFS clauses', () => {
  it('encodes a ref with VFS, then Name', () => {
    expect(JSON.stringify(ref(V, 'photos'))).toBe(`{"VFS":"${V}","Name":"photos"}`);
  });

  it('normalizes the ref identity', () => {
    expect(ref(V.toUpperCase(), DEFAULT_NAME)).toEqual({ VFS: V, Name: 'default' });
  });

  it('lists identities and refs in a read clause', () => {
    expect(JSON.stringify(readClause([W, ref(V, 'photos')]))).toBe(
      '{"Type":"mod.vfs.read_action","Constraints":[' +
        `{"Type":"identity","Object":"${W}"},` +
        `{"Type":"mod.vfs.ref","Object":{"VFS":"${V}","Name":"photos"}}` +
        '],"Delegation":0}',
    );
  });

  it('builds a write clause from a plain ref object, with a delegation', () => {
    const c = writeClause([{ VFS: V, Name: 'photos' }], { delegation: 2 });

    expect(c).toEqual({
      Type: 'mod.vfs.write_action',
      Constraints: [{ Type: 'mod.vfs.ref', Object: { VFS: V, Name: 'photos' } }],
      Delegation: 2,
    });
    expect(toClause(c)).toEqual(c);
  });

  it.each([
    ['no members', []],
    ['the zero identity', ['anyone']],
    ['the all-zero key', [ANYONE_KEY]],
    ['an alias', ['alice']],
    ['a ref with an empty name', [{ VFS: V, Name: '' }]],
    ['a ref with an invalid name', [{ VFS: V, Name: '..' }]],
    ['a ref of the zero identity', [{ VFS: 'anyone', Name: 'photos' }]],
    ['a null member', [null]],
  ])('refuses %s', (_, members) => {
    expect(() => readClause(members as never)).toThrow(TypeError);
    expect(() => writeClause(members as never)).toThrow(TypeError);
  });

  it('refuses a delegation outside 0 to 255', () => {
    expect(() => readClause([V], { delegation: 256 })).toThrow(TypeError);
  });
});

describe('vfs types', () => {
  /** Decode `frame` the way a stream does: through the receiver of a socket. */
  async function receive(frame: string): Promise<AstralObject | null> {
    let onMessage: (event: unknown) => void = () => {};
    const ws: WebSocketLike = {
      send() {},
      close() {},
      readyState: 1,
      addEventListener(type, listener) {
        if (type === 'message') onMessage = listener;
      },
    };
    const receiver = new Receiver(ws);
    onMessage({ data: frame });
    return receiver.next();
  }

  it('decodes a read action an evaluator receives, Name after VFSID', async () => {
    const o = await receive(
      `{"Type":"mod.vfs.read_action","Object":{"Nonce":"a1b2c3d4e5f60718","ActorID":"${W}","VFSID":"${V}","Name":"photos","Path":"/notes/today.txt"}}\n`,
    );

    expect(o!.type).toBe(Types.readAction);
    const action = o!.value as ReadActionValue;
    expect(Object.keys(action)).toEqual(['Nonce', 'ActorID', 'VFSID', 'Name', 'Path']);
    expect(action).toEqual({
      Nonce: 'a1b2c3d4e5f60718',
      ActorID: W,
      VFSID: V,
      Name: 'photos',
      Path: '/notes/today.txt',
    });
  });

  it('decodes a manage action over the whole set', async () => {
    const o = await receive(
      `{"Type":"mod.vfs.manage_action","Object":{"Nonce":"a1b2c3d4e5f60718","ActorID":"${W}","VFSID":null,"Name":""}}\n`,
    );

    expect(o!.value as ManageActionValue).toEqual({
      Nonce: 'a1b2c3d4e5f60718',
      ActorID: W,
      VFSID: null,
      Name: '',
    });
  });

  it('decodes an info with the name, the identity totals and the VFS usage', async () => {
    const o = await receive(`{"Type":"mod.vfs.info","Object":${JSON.stringify(INFO)}}\n`);

    expect(Object.keys(o!.value as InfoValue)).toEqual([
      'VFS',
      'Name',
      'Root',
      'Usage',
      'Quota',
      'Inodes',
      'InodeLimit',
      'Evaluator',
      'VFSUsage',
      'VFSInodes',
      'VFSCount',
      'VFSLimit',
    ]);
    expect(o!.value).toEqual(INFO);
  });

  it('reads the folder bit of an entry', () => {
    expect(isFolder(ENTRY)).toBe(false);
    expect(isFolder({ ...ENTRY, Flags: FLAG_FOLDER })).toBe(true);
  });
});

/** Ops that act on one VFS, called with the given name options. */
const NAMED: Array<
  [string, (c: Vfs, n: NameOptions) => Promise<unknown>, AstralObject[], string, string]
> = [
  [
    'create',
    (c, n) => c.create(V, n),
    [ACK],
    `vfs.create?vfs=${V}`,
    `vfs.create?vfs=${V}&name=photos`,
  ],
  [
    'ls',
    (c, n) => c.ls('/notes', n),
    [ENTRY_REPLY],
    'vfs.ls?path=%2Fnotes',
    'vfs.ls?name=photos&path=%2Fnotes',
  ],
  [
    'stat',
    (c, n) => c.stat('/a.txt', n),
    [ENTRY_REPLY],
    'vfs.stat?path=%2Fa.txt',
    'vfs.stat?name=photos&path=%2Fa.txt',
  ],
  ['statfs', (c, n) => c.statfs(n), [INFO_REPLY], 'vfs.statfs', 'vfs.statfs?name=photos'],
  [
    'write',
    (c, n) => c.write('/a.txt', 'hello\n', n),
    [ACK, ENTRY_REPLY],
    'vfs.write?path=%2Fa.txt&in=text',
    'vfs.write?name=photos&path=%2Fa.txt&in=text',
  ],
  [
    'mkdir',
    (c, n) => c.mkdir('/notes', n),
    [ACK],
    'vfs.mkdir?path=%2Fnotes',
    'vfs.mkdir?name=photos&path=%2Fnotes',
  ],
  [
    'move',
    (c, n) => c.move('/a.txt', '/b.txt', n),
    [ENTRY_REPLY],
    'vfs.move?from=%2Fa.txt&to=%2Fb.txt',
    'vfs.move?name=photos&from=%2Fa.txt&to=%2Fb.txt',
  ],
  [
    'remove',
    (c, n) => c.remove('/notes', { ...n, recursive: true }),
    [ACK],
    'vfs.remove?path=%2Fnotes&recursive=true',
    'vfs.remove?name=photos&path=%2Fnotes&recursive=true',
  ],
  [
    'touch',
    (c, n) => c.touch('/a.txt', n),
    [ENTRY_REPLY],
    'vfs.touch?path=%2Fa.txt',
    'vfs.touch?name=photos&path=%2Fa.txt',
  ],
  [
    'chtimes',
    (c, n) => c.chtimes('/a.txt', new Date('2026-01-01T00:00:00Z'), n),
    [ENTRY_REPLY],
    'vfs.chtimes?path=%2Fa.txt&time=2026-01-01T00%3A00%3A00.000Z',
    'vfs.chtimes?name=photos&path=%2Fa.txt&time=2026-01-01T00%3A00%3A00.000Z',
  ],
];

describe('Vfs query arguments', () => {
  it.each(NAMED)('%s sends no name when none is given', async (_, call, replies, without) => {
    const { transport, routed } = recordingTransport(replies);

    await call(vfsOn(transport), {});

    expect(routed).toHaveLength(1);
    expect(routed[0]!.Query).toBe(without);
  });

  it.each(NAMED)('%s sends the name it is given', async (_, call, replies, __, withName) => {
    const { transport, routed } = recordingTransport(replies);

    await call(vfsOn(transport), { name: 'photos' });

    expect(routed[0]!.Query).toBe(withName);
  });

  it.each(NAMED)('%s refuses an empty name and routes nothing', async (_, call, replies) => {
    const { transport, routed } = recordingTransport(replies);

    await expect(call(vfsOn(transport), { name: '' })).rejects.toThrow(TypeError);
    expect(routed).toHaveLength(0);
  });

  it('sends vfs before name when both are given', async () => {
    const { transport, routed } = recordingTransport([ENTRY_REPLY]);

    await vfsOn(transport).stat('/a.txt', { vfs: W, name: 'default' });

    expect(routed[0]!.Query).toBe(`vfs.stat?vfs=${W}&name=default&path=%2Fa.txt`);
  });

  it('sends vfs alone when only vfs is given', async () => {
    const { transport, routed } = recordingTransport([INFO_REPLY]);

    await vfsOn(transport).statfs({ vfs: W });

    expect(routed[0]!.Query).toBe(`vfs.statfs?vfs=${W}`);
  });

  it('lists the root without a path argument', async () => {
    const { transport, routed } = recordingTransport([]);

    expect(await vfsOn(transport).ls()).toEqual([]);
    expect(routed[0]!.Query).toBe('vfs.ls');
  });

  it('sends no limit, evaluator or recursive it is not given', async () => {
    const calls: Array<[(c: Vfs) => Promise<unknown>, AstralObject[], string]> = [
      [(c) => c.setQuota(V), [ACK], `vfs.set_quota?vfs=${V}`],
      [(c) => c.setEvaluator(V), [ACK], `vfs.set_evaluator?vfs=${V}`],
      [(c) => c.remove('/a.txt'), [ACK], 'vfs.remove?path=%2Fa.txt'],
    ];
    for (const [call, replies, query] of calls) {
      const { transport, routed } = recordingTransport(replies);
      await call(vfsOn(transport));
      expect(routed[0]!.Query).toBe(query);
    }
  });

  it('sends a chtimes time string as given, after vfs, name and path', async () => {
    const { transport, routed } = recordingTransport([ENTRY_REPLY]);

    await vfsOn(transport).chtimes('/a.txt', '2026-01-01T00:00:00Z', { vfs: W, name: 'photos' });

    expect(routed[0]!.Query).toBe(
      `vfs.chtimes?vfs=${W}&name=photos&path=%2Fa.txt&time=2026-01-01T00%3A00%3A00Z`,
    );
  });

  it('sends no time with touch, even when one is passed', async () => {
    const { transport, routed } = recordingTransport([ENTRY_REPLY]);

    await vfsOn(transport).touch('/a.txt', { time: new Date() } as never);

    expect(routed[0]!.Query).toBe('vfs.touch?path=%2Fa.txt');
  });

  it('sends a uint64 limit above 2^53 as a bigint', async () => {
    const { transport, routed } = recordingTransport([ACK]);

    await vfsOn(transport).setQuota(V, { bytes: 2n ** 63n, inodes: 0 });

    expect(routed[0]!.Query).toBe(`vfs.set_quota?vfs=${V}&bytes=9223372036854775808&inodes=0`);
  });

  it.each([
    ['a negative limit', { bytes: -1 }],
    ['a fraction', { inodes: 1.5 }],
    ['a bigint of 2^64', { bytes: 2n ** 64n }],
    ['a string', { bytes: '5' }],
    ['a negative VFS limit', { vfses: -1 }],
  ])('refuses %s and routes nothing', async (_, opts) => {
    const { transport, routed } = recordingTransport([ACK]);
    const vfs = vfsOn(transport);

    await expect(vfs.setQuota(V, opts as never)).rejects.toThrow(TypeError);
    expect(routed).toHaveLength(0);
  });

  it('refuses a recursive that is not a boolean and an invalid Date', async () => {
    const { transport, routed } = recordingTransport([ACK]);
    const vfs = vfsOn(transport);

    await expect(vfs.remove('/a', { recursive: 'yes' as never })).rejects.toThrow(TypeError);
    await expect(vfs.chtimes('/a', new Date(NaN))).rejects.toThrow(TypeError);
    await expect(vfs.chtimes('/a', 0 as never)).rejects.toThrow(TypeError);
    expect(routed).toHaveLength(0);
  });
});

describe('Vfs.setQuota', () => {
  it('sends vfs and the three limits of the identity, and no name', async () => {
    const { transport, routed } = recordingTransport([ACK]);

    await vfsOn(transport).setQuota(V, { bytes: 4294967296, inodes: 5000, vfses: 4 });

    expect(routed[0]!.Query).toBe(`vfs.set_quota?vfs=${V}&bytes=4294967296&inodes=5000&vfses=4`);
  });

  it.each([
    ['bytes alone', { bytes: 1024 }, 'bytes=1024'],
    ['inodes alone', { inodes: 10 }, 'inodes=10'],
    ['vfses alone', { vfses: 0 }, 'vfses=0'],
    ['bytes and vfses', { bytes: 0, vfses: 2 }, 'bytes=0&vfses=2'],
  ])('sends %s and leaves the other limits out', async (_, opts, limits) => {
    const { transport, routed } = recordingTransport([ACK]);

    await vfsOn(transport).setQuota(V, opts);

    expect(routed[0]!.Query).toBe(`vfs.set_quota?vfs=${V}&${limits}`);
  });

  it('sends vfs alone when no limit is given, and ignores a name', async () => {
    const { transport, routed } = recordingTransport([ACK]);

    await vfsOn(transport).setQuota(V, { name: 'photos' } as never);

    expect(routed[0]!.Query).toBe(`vfs.set_quota?vfs=${V}`);
  });

  it('surfaces a refusal', async () => {
    const { transport } = recordingTransport([{ type: 'error_message', value: 'not permitted' }]);

    await expect(vfsOn(transport).setQuota(V)).rejects.toThrow(
      new RemoteError(Refusals.notPermitted),
    );
  });
});

describe('Vfs.setEvaluator', () => {
  // One evaluator per identity (operator, 2026-12-23): it answers for every
  // VFS of the identity, so vfs.set_evaluator takes vfs and endpoint and no name.
  it('sends vfs and the endpoint, and no name', async () => {
    const { transport, routed } = recordingTransport([ACK]);

    await vfsOn(transport).setEvaluator(V, { endpoint: `astral://${V}:vfs.authorize` });

    expect(routed).toHaveLength(1);
    expect(routed[0]!.Query).toBe(
      `vfs.set_evaluator?vfs=${V}&endpoint=astral%3A%2F%2F${V}%3Avfs.authorize`,
    );
  });

  it('clears the evaluator with an empty endpoint', async () => {
    const { transport, routed } = recordingTransport([ACK]);

    await vfsOn(transport).setEvaluator(V, { endpoint: '' });

    expect(routed[0]!.Query).toBe(`vfs.set_evaluator?vfs=${V}&endpoint=`);
  });

  it('ignores a name, which the op does not take', async () => {
    const { transport, routed } = recordingTransport([ACK]);

    await vfsOn(transport).setEvaluator(V, {
      name: 'photos',
      endpoint: `astral://${V}:vfs.authorize`,
    } as never);

    expect(routed[0]!.Query).toBe(
      `vfs.set_evaluator?vfs=${V}&endpoint=astral%3A%2F%2F${V}%3Avfs.authorize`,
    );
  });
});

describe('Vfs.create', () => {
  it('surfaces no vfses left', async () => {
    const { transport } = recordingTransport([{ type: 'error_message', value: 'no vfses left' }]);

    await expect(vfsOn(transport).create(V, { name: 'photos' })).rejects.toThrow(
      new RemoteError(Refusals.noVfsesLeft),
    );
  });
});

describe('Vfs answers', () => {
  it('volumes sends no arguments and returns every info', async () => {
    const other = { ...INFO, Name: DEFAULT_NAME };
    const { transport, routed } = recordingTransport([
      INFO_REPLY,
      { type: 'mod.vfs.info', value: other },
    ]);

    expect(await vfsOn(transport).volumes()).toEqual([INFO, other]);
    expect(routed[0]!.Query).toBe('vfs.volumes');
  });

  it('returns the entries, the entry and the info', async () => {
    const vfs = (replies: AstralObject[]) => vfsOn(recordingTransport(replies).transport);

    expect(await vfs([ENTRY_REPLY, ENTRY_REPLY]).ls('/')).toEqual([ENTRY, ENTRY]);
    expect(await vfs([ENTRY_REPLY]).stat('/a.txt')).toEqual(ENTRY);
    expect(await vfs([ENTRY_REPLY]).move('/a.txt', '/b.txt')).toEqual(ENTRY);
    expect(await vfs([ENTRY_REPLY]).touch('/a.txt')).toEqual(ENTRY);
    expect(await vfs([ENTRY_REPLY]).chtimes('/a.txt', '2026-01-01T00:00:00Z')).toEqual(ENTRY);
    expect(await vfs([INFO_REPLY]).statfs()).toEqual(INFO);
  });

  it('surfaces the node refusals as RemoteError', async () => {
    const refuse = (message: string) =>
      vfsOn(recordingTransport([{ type: 'error_message', value: message }]).transport);

    await expect(refuse(Refusals.invalidName).stat('/')).rejects.toThrow(
      new RemoteError('invalid name'),
    );
    await expect(refuse(Refusals.noSuchVfs).statfs({ name: 'nope' })).rejects.toThrow(
      new RemoteError('no such vfs'),
    );
    await expect(refuse(Refusals.folderNotEmpty).remove('/notes')).rejects.toThrow(RemoteError);
    await expect(
      refuse(Refusals.invalidTime).chtimes('/a', '1960-01-01T00:00:00Z'),
    ).rejects.toThrow(new RemoteError('invalid time'));
    await expect(refuse(Refusals.notPermitted).volumes()).rejects.toThrow(RemoteError);
  });

  it('surfaces an error that follows entries already sent', async () => {
    const { transport } = recordingTransport([
      ENTRY_REPLY,
      { type: 'error_message', value: 'not a folder' },
    ]);

    await expect(vfsOn(transport).ls('/a.txt/x')).rejects.toThrow(new RemoteError('not a folder'));
  });

  it('refuses an answer the op does not define', async () => {
    const vfs = (replies: AstralObject[]) => vfsOn(recordingTransport(replies).transport);

    await expect(vfs([ENTRY_REPLY]).mkdir('/a')).rejects.toThrow(ProtocolError);
    await expect(vfs([ACK]).stat('/a')).rejects.toThrow(ProtocolError);
    await expect(vfs([]).create(V)).rejects.toThrow(ProtocolError);
    await expect(vfs([]).statfs()).rejects.toThrow(ProtocolError);
    await expect(vfs([INFO_REPLY]).ls('/')).rejects.toThrow(ProtocolError);
  });
});

describe('Vfs.write', () => {
  const COMMIT = '#[mod.objects.commit_msg]\n';

  it('reads the ack, sends blob lines then the commit, and returns the entry', async () => {
    const { transport, routed, streamed, texts, closes } = recordingTransport([ACK, ENTRY_REPLY]);

    const entry = await vfsOn(transport).write('/a.txt', 'hello\n');

    expect(entry).toEqual(ENTRY);
    expect(routed[0]!.Query).toBe('vfs.write?path=%2Fa.txt&in=text');
    expect(texts).toEqual(['#[]:aGVsbG8K\n', COMMIT]);
    expect(streamed).toEqual([]);
    expect(closes()).toBe(1);
  });

  it('splits content into chunks of at most WRITE_CHUNK_SIZE bytes', async () => {
    const { transport, texts } = recordingTransport([ACK, ENTRY_REPLY]);
    const content = Uint8Array.from({ length: WRITE_CHUNK_SIZE * 2 + 1 }, (_, i) => i % 251);

    await vfsOn(transport).write('/big', content);

    expect(texts).toHaveLength(4);
    expect(texts[3]).toBe(COMMIT);
    const chunks = texts.slice(0, 3).map(blobBytes);
    expect(chunks.map((c) => c.length)).toEqual([WRITE_CHUNK_SIZE, WRITE_CHUNK_SIZE, 1]);
    const joined = new Uint8Array(content.length);
    let at = 0;
    for (const c of chunks) {
      joined.set(c, at);
      at += c.length;
    }
    expect(joined).toEqual(content);
  });

  it('commits empty content with no blob', async () => {
    const { transport, texts } = recordingTransport([ACK, ENTRY_REPLY]);

    await vfsOn(transport).write('/empty', new Uint8Array(0));

    expect(texts).toEqual([COMMIT]);
  });

  it('streams the chunks of an async iterable and of an ArrayBuffer', async () => {
    async function* parts() {
      yield new TextEncoder().encode('hel');
      yield new TextEncoder().encode('lo\n');
    }
    const a = recordingTransport([ACK, ENTRY_REPLY]);
    await vfsOn(a.transport).write('/a.txt', parts());
    expect(a.texts).toEqual(['#[]:aGVs\n', '#[]:bG8K\n', COMMIT]);

    const b = recordingTransport([ACK, ENTRY_REPLY]);
    await vfsOn(b.transport).write('/a.txt', new TextEncoder().encode('hello\n').buffer);
    expect(b.texts).toEqual(['#[]:aGVsbG8K\n', COMMIT]);
  });

  it('sends no content when the node refuses before the ack', async () => {
    const { transport, texts, closes } = recordingTransport([
      { type: 'error_message', value: 'is a folder' },
    ]);

    await expect(vfsOn(transport).write('/notes', 'x')).rejects.toThrow(
      new RemoteError(Refusals.isAFolder),
    );
    expect(texts).toEqual([]);
    expect(closes()).toBe(1);
  });

  it('surfaces a refusal after the content', async () => {
    const { transport, texts } = recordingTransport([
      ACK,
      { type: 'error_message', value: 'quota exceeded' },
    ]);

    await expect(vfsOn(transport).write('/a.txt', 'hello\n')).rejects.toThrow(
      new RemoteError(Refusals.quotaExceeded),
    );
    expect(texts).toEqual(['#[]:aGVsbG8K\n', COMMIT]);
  });

  it('refuses content of another form and routes nothing', async () => {
    const { transport, routed } = recordingTransport([ACK, ENTRY_REPLY]);

    await expect(vfsOn(transport).write('/a', 42 as never)).rejects.toThrow(TypeError);
    expect(routed).toHaveLength(0);
  });

  it('closes the stream without a commit on a chunk that is not bytes', async () => {
    const { transport, texts, closes } = recordingTransport([ACK, ENTRY_REPLY]);

    await expect(vfsOn(transport).write('/a', ['text' as never])).rejects.toThrow(TypeError);
    expect(texts).toEqual([]);
    expect(closes()).toBe(1);
  });

  it('refuses a missing ack or entry', async () => {
    const vfs = (replies: AstralObject[]) => vfsOn(recordingTransport(replies).transport);

    await expect(vfs([ENTRY_REPLY]).write('/a', 'x')).rejects.toThrow(ProtocolError);
    await expect(vfs([]).write('/a', 'x')).rejects.toThrow(ProtocolError);
    await expect(vfs([ACK]).write('/a', 'x')).rejects.toThrow(ProtocolError);
  });

  it('fails on a transport that cannot send raw text', async () => {
    const queue: AstralObject[] = [{ type: MessageTypes.QueryAccepted, value: {} }, ACK];
    const transport: Transport = {
      async open() {
        return {
          hostInfo: { identity: NODE, alias: 'node' },
          guestID: GUEST,
          send() {},
          async recv() {
            return queue.shift() ?? null;
          },
          close() {},
        } as Session;
      },
    };

    await expect(vfsOn(transport).write('/a', 'x')).rejects.toThrow(ProtocolError);
  });
});
