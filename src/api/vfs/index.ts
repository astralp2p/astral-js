// api/vfs — the vfs protocol client (named VFSes: folders and files of an identity).
// Built on the apphost WebSocket client's query. Ops: volumes, create, setQuota,
// setEvaluator, ls, stat, statfs, write, mkdir, move, remove, touch, chtimes.

/**
 * The `vfs` protocol client: read and change the VFSes of the node.
 *
 * A VFS is a tree of named folders and files that belongs to an identity. One
 * identity may hold several VFSes, told apart by name; an op that names none
 * acts on the VFS named {@link DEFAULT_NAME}. Every method whose op takes `vfs`
 * also takes `name`, except {@link Vfs.setQuota} and {@link Vfs.setEvaluator},
 * and sends each only when it is given: an absent `vfs` is the caller, and an
 * absent `name` is `default`. Limits belong to the identity and cover all its
 * VFSes together: bytes, inodes and the number of VFSes ({@link Vfs.setQuota}).
 * No VFS has limits of its own. The evaluator belongs to the identity too, and
 * answers for every VFS of it ({@link Vfs.setEvaluator}).
 *
 * A thin, typed wrapper over a {@link Host}. Grounded in the protocol spec
 * under `.ai/system/protocols/vfs/` (`ops/vfs.*.md`, `types/mod.vfs.*.md`) and
 * the named-VFS wire spec, which adds `name`, `mod.vfs.ref`, the identity's
 * limits and the VFS's own usage in `mod.vfs.info`, an identity-level
 * `vfs.set_quota`, and one evaluator per identity, set by `vfs.set_evaluator`
 * with no `name`.
 *
 * NOT HERE. `vfs.read` answers the raw bytes of a file with no framing. Over
 * `astral.json.v1` the node splits those bytes into text frames on newlines,
 * keeps back the bytes after the last newline, and a frame that is not valid
 * UTF-8 fails the socket, so the content cannot arrive intact. Like
 * `objects.read` it waits for a binary transport. `vfs.authorize` is the op an
 * app serves as the evaluator of its identity's VFSes, not one it calls: see
 * {@link ReadActionValue}.
 *
 * Refusals arrive as an `error_message`, surfaced as a {@link RemoteError}
 * whose message is one of {@link Refusals}.
 *
 * @module api/vfs
 */

import type { Host } from '../../apphost/host.js';
import type { Stream } from '../../apphost/stream.js';
import type { QueryArgs } from '../../astral/encoding.js';
import type { Identity } from '../../astral/identity.js';
import type { AstralObject } from '../../astral/object.js';
import { isAck, isError } from '../../astral/object.js';
import { ProtocolError, RemoteError, readErrorMessage } from '../../astral/errors.js';
import { FLAG_FOLDER, Ops, Types, WRITE_CHUNK_SIZE } from './consts.js';
import { validateName } from './scope.js';
import type { EntryValue, InfoValue } from './types.js';

export {
  Ops,
  Types,
  Refusals,
  DEFAULT_NAME,
  MAX_NAME_LEN,
  FLAG_FOLDER,
  WRITE_CHUNK_SIZE,
} from './consts.js';
export {
  isValidName,
  validateName,
  ref,
  memberEnvelope,
  readClause,
  writeClause,
} from './scope.js';
export type { VfsMember, VfsClauseOptions } from './scope.js';
export type {
  EntryValue,
  InfoValue,
  ReadActionValue,
  WriteActionValue,
  ManageActionValue,
  RefValue,
} from './types.js';

/** Which VFS an op acts on. Each field is sent only when it is given. */
export interface VfsOptions {
  /** The identity the VFS belongs to, sent as `vfs`. Absent: the caller. */
  vfs?: Identity | string;
  /**
   * The VFS's name, sent as `name`. Absent: {@link DEFAULT_NAME}. It must keep
   * the rules of a name ({@link isValidName}); an empty name is invalid.
   */
  name?: string;
}

/** Which named VFS of a given identity an administration op acts on. */
export interface NameOptions {
  /** The VFS's name, sent as `name`. Absent: {@link DEFAULT_NAME}. */
  name?: string;
}

/** A `uint64` argument: a non-negative safe integer, or a bigint below 2^64. */
export type Uint64 = number | bigint;

/**
 * Options for {@link Vfs.setQuota}: the limits of an identity, which cover all
 * its VFSes together. Each is sent only when it is given; an absent one leaves
 * that limit as it is, so a limit never set keeps following the node's config.
 * `0` means no limit.
 */
export interface SetQuotaOptions {
  /** The byte limit, sent as `bytes`. */
  bytes?: Uint64;
  /** The inode limit, sent as `inodes`. */
  inodes?: Uint64;
  /** The limit on the number of VFSes, `default` included, sent as `vfses`. */
  vfses?: Uint64;
}

/**
 * Options for {@link Vfs.setEvaluator}. There is no `name`: the evaluator
 * belongs to the identity and answers for every VFS of it.
 */
export interface SetEvaluatorOptions {
  /**
   * The evaluator, `astral://<identity-or-alias>:<op>`, at most 255 bytes,
   * sent as `endpoint`. Absent or empty: the evaluator is cleared.
   */
  endpoint?: string;
}

/** Options for {@link Vfs.remove}. */
export interface RemoveOptions extends VfsOptions {
  /** Remove a folder with everything below it, sent as `recursive`. Absent: `false`. */
  recursive?: boolean;
}

/**
 * The content of a file for {@link Vfs.write}: a string (written as UTF-8),
 * bytes, or an iterable or async iterable of byte chunks (such as the
 * `ReadableStream` of a `Blob`).
 */
export type WriteContent =
  string | Uint8Array | ArrayBuffer | Iterable<Uint8Array> | AsyncIterable<Uint8Array>;

/** Whether `entry` is a folder: bit {@link FLAG_FOLDER} of its `Flags`. */
export function isFolder(entry: EntryValue): boolean {
  return (entry.Flags & FLAG_FOLDER) !== 0;
}

/**
 * A client for the node's `vfs` protocol operations, bound to a connected
 * {@link Host}.
 *
 * @example
 * ```ts
 * const host = await connect('ws://127.0.0.1:8625', { token });
 * const vfs = new Vfs(host);
 *
 * await vfs.write('/notes/a.txt', 'hello\n');            // the caller's default VFS
 * const entries = await vfs.ls('/notes');
 * const info = await vfs.statfs({ name: 'photos' });     // another VFS of the caller
 * ```
 */
export class Vfs {
  private readonly host: Host;

  /** Bind a `vfs` protocol client to a connected {@link Host}. */
  constructor(host: Host) {
    this.host = host;
  }

  /**
   * List the facts of every VFS of the node, in the order they were created.
   *
   * `vfs.volumes` takes no arguments; each {@link InfoValue} carries its `Name`.
   * Asks `mod.vfs.manage_action` with no VFS; a caller that does not pass, and
   * a query that arrived over a link, is answered `not permitted`.
   */
  async volumes(): Promise<InfoValue[]> {
    const objs = await this.host.call(Ops.volumes);
    return objs.map((o) => expectValue<InfoValue>(Ops.volumes, o, Types.info));
  }

  /**
   * Create the VFS `name` of the identity `vfs`, with an empty root folder.
   * The new VFS has no evaluator of its own: the evaluator of `vfs`, if it
   * names one, answers for it. A VFS that exists succeeds, changes nothing
   * and counts nothing. When the identity already holds as many VFSes as its VFS limit,
   * the node answers `no vfses left` and creates nothing. Asks
   * `mod.vfs.manage_action`.
   *
   * @param vfs The identity the VFS belongs to; any non-zero identity.
   * @throws {TypeError} On an invalid `name`; nothing is routed then.
   */
  async create(vfs: Identity | string, opts: NameOptions = {}): Promise<void> {
    await this.ack(Ops.create, { vfs, ...nameArg(opts) });
  }

  /**
   * Set the limits of the identity `vfs`, which cover all its VFSes together:
   * the bytes and the inodes summed over its VFSes, and the number of its
   * VFSes. Only the limits given are sent, and an absent one stays as it is.
   * A limit below the current usage or count refuses growth and new VFSes,
   * and removes nothing. The op takes no `name`, needs no VFS to exist, and
   * asks `mod.vfs.manage_action` with an empty `Name`; a query that arrived
   * over a link, and the zero identity, are answered `not permitted`.
   *
   * @throws {TypeError} On a limit that is not a `uint64`; nothing is routed
   *   then.
   */
  async setQuota(vfs: Identity | string, opts: SetQuotaOptions = {}): Promise<void> {
    await this.ack(Ops.setQuota, { vfs, ...limitArgs(opts) });
  }

  /**
   * Set or clear the evaluator of the identity `vfs`: the endpoint the node
   * asks about a read or a write of any VFS of the identity that its own rules
   * refuse. The question the evaluator receives carries the `Name` of the VFS
   * asked about. An absent or empty `endpoint` clears it; an endpoint of
   * another form is answered `invalid endpoint`. The op takes no `name` and
   * needs no VFS to exist. It asks `mod.vfs.manage_action` with an empty
   * `Name`; without it, only the identity itself goes on, naming
   * `vfs.authorize` of any identity or any op of itself. A query that arrived
   * over a link is answered `not permitted`.
   */
  async setEvaluator(vfs: Identity | string, opts: SetEvaluatorOptions = {}): Promise<void> {
    const args: QueryArgs = { vfs };
    if (opts.endpoint !== undefined) args.endpoint = opts.endpoint;
    await this.ack(Ops.setEvaluator, args);
  }

  /**
   * List the entries of the folder at `path` in ascending byte order of
   * `Name`. An absent `path` is not sent, and the node lists `/`.
   *
   * @throws {TypeError} On an invalid `name`; nothing is routed then.
   */
  async ls(path?: string, opts: VfsOptions = {}): Promise<EntryValue[]> {
    const args = targetArgs(opts);
    if (path !== undefined) args.path = path;
    const objs = await this.host.call(Ops.ls, { args });
    return objs.map((o) => expectValue<EntryValue>(Ops.ls, o, Types.entry));
  }

  /**
   * Answer the entry at `path`. For `/` the entry has an empty `Name`, the
   * folder flag, the object ID of the root directory and no creation time.
   *
   * @throws {TypeError} On an invalid `name`; nothing is routed then.
   */
  async stat(path: string, opts: VfsOptions = {}): Promise<EntryValue> {
    return this.one<EntryValue>(Ops.stat, { ...targetArgs(opts), path }, Types.entry);
  }

  /**
   * Answer the facts about the VFS: its root, its own usage and inodes, and
   * the usage, inodes, VFS count and limits of its identity over all its
   * VFSes.
   *
   * @throws {TypeError} On an invalid `name`; nothing is routed then.
   */
  async statfs(opts: VfsOptions = {}): Promise<InfoValue> {
    return this.one<InfoValue>(Ops.statfs, targetArgs(opts), Types.info);
  }

  /**
   * Create or replace the file at `path` with `content`, and answer its entry.
   * The missing parent folders are created.
   *
   * Opens `vfs.write` with `in=text`, reads the node's `ack` (the writer is
   * open), sends the content as `blob` chunks of at most
   * {@link WRITE_CHUNK_SIZE} bytes, then one `mod.objects.commit_msg`, and
   * reads the `mod.vfs.entry`. A `blob` is untyped, which JSON cannot carry, so
   * the chunks travel as text-encoding lines (`#[]:<base64>` and
   * `#[mod.objects.commit_msg]`) through {@link Stream.sendText}; the answers
   * stay JSON. Content of no bytes stores an empty file.
   *
   * The node checks the VFS and the path before the `ack`, so `is a folder`
   * and `not a folder` arrive before any content is sent. A write that would
   * take the identity over its byte or inode limit answers `quota exceeded` or
   * `no inodes left` and changes nothing. A failure while the content is read
   * closes the stream before the commit, and the node changes nothing.
   *
   * @throws {TypeError} On an invalid `name` or `content` of another form
   *   (nothing is routed then), or a chunk of an iterable that is not a
   *   `Uint8Array` (the stream is closed, and nothing changes).
   * @throws {ProtocolError} On an answer the op does not define.
   */
  async write(path: string, content: WriteContent, opts: VfsOptions = {}): Promise<EntryValue> {
    checkContent(content);
    const op = Ops.write;
    const args: QueryArgs = { ...targetArgs(opts), path, in: 'text' };
    const stream = await this.host.query(op, { args });
    try {
      const answers = stream[Symbol.asyncIterator]();
      const opened = await answers.next();
      if (opened.done) throw new ProtocolError(`${op} returned no ack`);
      throwIfError(opened.value);
      if (!isAck(opened.value)) {
        throw new ProtocolError(`${op}: unexpected object type ${opened.value.type}`);
      }

      await sendContent(stream, content);
      stream.sendText(`#[${Types.commitMsg}]\n`);

      const written = await answers.next();
      if (written.done) throw new ProtocolError(`${op} returned no entry`);
      return expectValue<EntryValue>(op, written.value, Types.entry);
    } finally {
      stream.close();
    }
  }

  /**
   * Create the folder at `path` with its missing parents. A folder there, and
   * the root, succeed and change nothing; a file there is `already exists`.
   *
   * @throws {TypeError} On an invalid `name`; nothing is routed then.
   */
  async mkdir(path: string, opts: VfsOptions = {}): Promise<void> {
    await this.ack(Ops.mkdir, { ...targetArgs(opts), path });
  }

  /**
   * Move or rename the entry at `from` to `to`, and answer it at its new path.
   * The missing parents of `to` are created; the entry keeps its times.
   *
   * @throws {TypeError} On an invalid `name`; nothing is routed then.
   */
  async move(from: string, to: string, opts: VfsOptions = {}): Promise<EntryValue> {
    return this.one<EntryValue>(Ops.move, { ...targetArgs(opts), from, to }, Types.entry);
  }

  /**
   * Remove the entry at `path`. A folder that has entries needs `recursive`,
   * or it answers `folder not empty`. The root cannot be removed.
   *
   * @throws {TypeError} On an invalid `name` or a `recursive` that is not a
   *   boolean; nothing is routed then.
   */
  async remove(path: string, opts: RemoveOptions = {}): Promise<void> {
    const args: QueryArgs = { ...targetArgs(opts), path };
    if (opts.recursive !== undefined) {
      if (typeof opts.recursive !== 'boolean') throw new TypeError('recursive is not a boolean');
      args.recursive = opts.recursive;
    }
    await this.ack(Ops.remove, args);
  }

  /**
   * Set the modification time of the entry at `path` to the node's time, and
   * answer the entry. `vfs.touch` takes no time; {@link Vfs.chtimes} sets one
   * the caller chooses. The root cannot be touched.
   *
   * @throws {TypeError} On an invalid `name`; nothing is routed then.
   */
  async touch(path: string, opts: VfsOptions = {}): Promise<EntryValue> {
    return this.one<EntryValue>(Ops.touch, { ...targetArgs(opts), path }, Types.entry);
  }

  /**
   * Set the modification time of the entry at `path` to exactly `time`, and
   * answer the entry. Only `ModTime` changes: an entry has no access time, and
   * it keeps its `CreationTime`. The root cannot be changed. A time before the
   * Unix epoch, or outside the range the `time` type encodes, is answered
   * `invalid time`.
   *
   * @param time The new modification time: a `Date`, sent as RFC 3339, or an
   *   RFC 3339 string, sent as given.
   * @throws {TypeError} On an invalid `name` or an invalid `Date`; nothing is
   *   routed then.
   */
  async chtimes(path: string, time: Date | string, opts: VfsOptions = {}): Promise<EntryValue> {
    const args: QueryArgs = { ...targetArgs(opts), path, time: timeArg(time) };
    return this.one<EntryValue>(Ops.chtimes, args, Types.entry);
  }

  /** Route `op` with `args` and require a single `ack`. */
  private async ack(op: string, args: QueryArgs): Promise<void> {
    const objs = await this.host.call(op, { args });
    const o = objs[0];
    if (o === undefined) throw new ProtocolError(`${op} returned no ack`);
    if (!isAck(o)) throw new ProtocolError(`${op}: unexpected object type ${o.type}`);
  }

  /** Route `op` with `args` and return the value of its single answer of `type`. */
  private async one<T>(op: string, args: QueryArgs, type: string): Promise<T> {
    const objs = await this.host.call(op, { args });
    const o = objs[0];
    if (o === undefined) throw new ProtocolError(`${op} returned no ${type}`);
    return expectValue<T>(op, o, type);
  }
}

/** The `vfs` and `name` arguments of `opts`, each only when given. */
function targetArgs(opts: VfsOptions): QueryArgs {
  const args: QueryArgs = {};
  if (opts.vfs !== undefined) args.vfs = opts.vfs;
  return { ...args, ...nameArg(opts) };
}

/** The `name` argument of `opts` when given, checked against the rules of a name. */
function nameArg(opts: NameOptions): QueryArgs {
  return opts.name !== undefined ? { name: validateName(opts.name) } : {};
}

/** The `bytes`, `inodes` and `vfses` arguments of `opts`, each only when given. */
function limitArgs(opts: SetQuotaOptions): QueryArgs {
  const args: QueryArgs = {};
  if (opts.bytes !== undefined) args.bytes = checkUint64('bytes', opts.bytes);
  if (opts.inodes !== undefined) args.inodes = checkUint64('inodes', opts.inodes);
  if (opts.vfses !== undefined) args.vfses = checkUint64('vfses', opts.vfses);
  return args;
}

/** Return `v` checked to be a `uint64`. */
function checkUint64(name: string, v: unknown): Uint64 {
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return v;
  if (typeof v === 'bigint' && v >= 0n && v < 1n << 64n) return v;
  throw new TypeError(`${name} is not a uint64: ${String(v)}`);
}

/** The text of a `time` argument: a `Date` as RFC 3339, a string as given. */
function timeArg(t: Date | string): string {
  if (typeof t === 'string') return t;
  if (t instanceof Date && !Number.isNaN(t.getTime())) return t.toISOString();
  throw new TypeError(`time is not a valid Date or a string: ${String(t)}`);
}

/** Throw the {@link RemoteError} an `error_message` carries. */
function throwIfError(o: AstralObject): void {
  if (isError(o)) throw new RemoteError(readErrorMessage(o) ?? 'remote error');
}

/** The value of `o`, which must be of `type`. */
function expectValue<T>(op: string, o: AstralObject, type: string): T {
  throwIfError(o);
  if (o.type !== type) throw new ProtocolError(`${op}: unexpected object type ${o.type}`);
  return o.value as T;
}

/** Refuse `content` that is not one of the forms of {@link WriteContent}. */
function checkContent(content: unknown): void {
  if (typeof content === 'string' || content instanceof Uint8Array) return;
  if (content instanceof ArrayBuffer) return;
  if (typeof content === 'object' && content !== null) {
    if (Symbol.asyncIterator in content || Symbol.iterator in content) return;
  }
  throw new TypeError('content is not a string, bytes, or an iterable of byte chunks');
}

/** Send `content` as `blob` lines of at most {@link WRITE_CHUNK_SIZE} bytes each. */
async function sendContent(stream: Stream, content: WriteContent): Promise<void> {
  const send = (bytes: Uint8Array) => {
    for (let i = 0; i < bytes.length; i += WRITE_CHUNK_SIZE) {
      stream.sendText(blobLine(bytes.subarray(i, i + WRITE_CHUNK_SIZE)));
    }
  };
  if (typeof content === 'string') return send(new TextEncoder().encode(content));
  if (content instanceof Uint8Array) return send(content);
  if (content instanceof ArrayBuffer) return send(new Uint8Array(content));
  if (Symbol.asyncIterator in content) {
    for await (const chunk of content) send(checkChunk(chunk));
    return;
  }
  for (const chunk of content) send(checkChunk(chunk));
}

/** Return `chunk` checked to be a `Uint8Array`. */
function checkChunk(chunk: unknown): Uint8Array {
  if (!(chunk instanceof Uint8Array)) throw new TypeError('a content chunk is not a Uint8Array');
  return chunk;
}

/** The text encoding of a `blob` holding `bytes`: `#[]:` and its Base64, one line. */
function blobLine(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x2000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x2000));
  }
  return `#[]:${btoa(binary)}\n`;
}
