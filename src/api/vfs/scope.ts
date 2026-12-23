// api/vfs/scope — VFS names, mod.vfs.ref, and read and write clauses that list VFSes.
//
// Mirrors astral-go api/vfs (name.go, ref.go, and `lists` in actions.go) under
// the named-VFS wire spec.

import { isAnyone, parseIdentity, type Identity } from '../../astral/identity.js';
import type { WireEnvelope } from '../../astral/object.js';
import { toClause, type ClauseValue } from '../auth/types.js';
import { MAX_NAME_LEN, Types } from './consts.js';
import type { RefValue } from './types.js';

// A UTF-16 surrogate with no partner: a string holding one has no UTF-8 form.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/**
 * Whether `name` keeps the rules of a VFS name, which are the rules of an entry
 * name: valid UTF-8 of 1 to {@link MAX_NAME_LEN} bytes, no `/`, no NUL, and not
 * `.` or `..`. An empty name is invalid; an op sent no name acts on
 * `DEFAULT_NAME`.
 */
export function isValidName(name: unknown): name is string {
  if (typeof name !== 'string') return false;
  if (name === '.' || name === '..') return false;
  if (name.includes('/') || name.includes('\0')) return false;
  if (LONE_SURROGATE.test(name)) return false;
  const bytes = new TextEncoder().encode(name).length;
  return bytes >= 1 && bytes <= MAX_NAME_LEN;
}

/**
 * Check `name` with {@link isValidName} and return it.
 *
 * @throws {TypeError} `invalid name: <name>` when it breaks the rules; the node
 *   answers such a name `invalid name`.
 */
export function validateName(name: string): string {
  if (!isValidName(name)) throw new TypeError(`invalid name: ${JSON.stringify(name)}`);
  return name;
}

/**
 * Build a `mod.vfs.ref` value naming the VFS `name` of the identity `vfs`,
 * with its fields in wire order: `VFS`, then `Name`.
 *
 * @throws {TypeError} If `vfs` is not a 66-hex identity or is the zero
 *   identity, or `name` breaks the rules of a name.
 */
export function ref(vfs: Identity | string, name: string): RefValue {
  return { VFS: nonZeroIdentity(vfs), Name: validateName(name) };
}

/**
 * A member of the constraints of a read or a write clause: an identity, which
 * covers every VFS of that identity, or a {@link RefValue}, which covers that
 * one named VFS.
 */
export type VfsMember = Identity | string | RefValue;

/**
 * The constraint envelope of `member`: an `identity` for an identity, a
 * `mod.vfs.ref` for a {@link RefValue}.
 *
 * @throws {TypeError} On a member that covers nothing: an identity that is not
 *   66-hex or is the zero identity, or a ref with such a `VFS` or an invalid
 *   `Name`. The node lets a bundle holding any such member cover nothing.
 */
export function memberEnvelope(member: VfsMember): WireEnvelope {
  if (typeof member === 'string') return { Type: 'identity', Object: nonZeroIdentity(member) };
  if (typeof member !== 'object' || member === null) {
    throw new TypeError('a VFS member is not an identity or a mod.vfs.ref');
  }
  return { Type: Types.ref, Object: ref(member.VFS, member.Name) };
}

/** Options of {@link readClause} and {@link writeClause}. */
export interface VfsClauseOptions {
  /** How many hops a delegated chain may have below the clause (0–255); `0` by default. */
  delegation?: number;
}

/**
 * Build a `mod.vfs.read_action` clause whose constraints list `members`.
 *
 * The clause covers a read of a VFS when a member covers it: an identity
 * covers every VFS of that identity, and a {@link RefValue} covers one named
 * VFS and no other VFS of its identity. It does not narrow the path.
 *
 * @throws {TypeError} On an empty list or a member {@link memberEnvelope}
 *   refuses; nothing is built then.
 */
export function readClause(members: VfsMember[], opts: VfsClauseOptions = {}): ClauseValue {
  return vfsClause(Types.readAction, members, opts);
}

/**
 * Build a `mod.vfs.write_action` clause whose constraints list `members`, as
 * {@link readClause} does. A write does not imply a read.
 *
 * @throws {TypeError} On an empty list or a member {@link memberEnvelope}
 *   refuses; nothing is built then.
 */
export function writeClause(members: VfsMember[], opts: VfsClauseOptions = {}): ClauseValue {
  return vfsClause(Types.writeAction, members, opts);
}

function vfsClause(type: string, members: VfsMember[], opts: VfsClauseOptions): ClauseValue {
  // why: a nil or empty bundle covers nothing, so a clause without members
  // would grant nothing.
  if (members.length === 0) throw new TypeError(`${type}: no VFS members`);
  return toClause({
    Type: type,
    Constraints: members.map(memberEnvelope),
    Delegation: opts.delegation ?? 0,
  });
}

/** `id` parsed as an identity, refused when it is the zero identity. */
function nonZeroIdentity(id: Identity | string): Identity {
  if (typeof id !== 'string') throw new TypeError('a VFS identity is not a string');
  const parsed = parseIdentity(id);
  if (isAnyone(parsed)) throw new TypeError('a VFS identity is the zero identity');
  return parsed;
}
