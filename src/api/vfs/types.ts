// api/vfs/types — the JSON values of the vfs protocol objects.
//
// Spec: the astral-docs pages protocols/vfs/types/, with the named-VFS wire
// spec (a `Name` after the VFS identity, the identity's limits and this VFS's
// own usage in `mod.vfs.info`, and the new `mod.vfs.ref`). Field names are the
// Go struct's exported names (astral-go api/vfs), declared in wire order. This
// SDK speaks JSON only, where a decoder reads the fields by name; the order
// matters to the binary encoding and to the JSON this SDK writes (see `ref`).
//
// UINT64 PRECISION — the counters and limits are `uint64` on the wire, decoded
// as JSON numbers. A value above `Number.MAX_SAFE_INTEGER` (2^53 − 1) loses
// precision here, the SDK's existing convention (`LinkInfoValue.BytesThroughput`).

import type { Identity } from '../../astral/identity.js';
import type { Nonce } from '../../astral/nonce.js';
import type { ObjectID } from '../../astral/objectid.js';

/**
 * The JSON `value` of a `mod.vfs.entry`: one name in a folder.
 *
 * `ID` is the object ID of the content for a file, and of the
 * `mod.vfs.directory` for a folder; the size of a file is the size its `ID`
 * encodes. The folder bit of `Flags` never changes after the entry is created.
 */
export interface EntryValue {
  /** The entry's name; empty for the root. */
  Name: string;
  /** The object ID of the file's content or of the folder's directory. */
  ID: ObjectID;
  /** Bit 0 (`FLAG_FOLDER`) is set for a folder (`uint16`). */
  Flags: number;
  /** The modification time (RFC 3339 string). */
  ModTime: string;
  /**
   * The time the name was created (RFC 3339 string). The root has none: Go's
   * zero time, `0001-01-01T00:00:00Z`.
   */
  CreationTime: string;
}

/**
 * The JSON `value` of a `mod.vfs.info`: the facts about one VFS and about the
 * limits of its identity, which cover all the identity's VFSes together.
 *
 * `Usage` and `Inodes` are the identity's totals over all its VFSes;
 * `VFSUsage` and `VFSInodes` are this VFS's own. Usage counts the bytes of file
 * content, each distinct object ID once in a VFS, so content held by two VFSes
 * counts in each. Inodes count the entries, files and folders, and not the
 * root. A VFS has no limits of its own. A limit of `0` means no limit, and a
 * limit `vfs.set_quota` never set is reported with its config value.
 */
export interface InfoValue {
  /** The identity the VFS belongs to. */
  VFS: Identity;
  /** The VFS's name; `DEFAULT_NAME` for the VFS a caller names none of. */
  Name: string;
  /** The object ID of the root directory, which identifies the VFS. */
  Root: ObjectID;
  /** The sum of the bytes of content over every VFS of the identity (`uint64`). */
  Usage: number;
  /** The identity's byte limit in effect (`uint64`); `0` is no limit. */
  Quota: number;
  /** The sum of the entries over every VFS of the identity (`uint64`). */
  Inodes: number;
  /** The identity's inode limit in effect (`uint64`); `0` is no limit. */
  InodeLimit: number;
  /**
   * The identity's evaluator: the endpoint the node asks about a caller its
   * own rules refuse on any VFS of the identity,
   * `astral://<identity-or-alias>:<op>`; empty when there is none. Every VFS
   * of one identity reports the same endpoint.
   */
  Evaluator: string;
  /** Bytes of content this VFS holds (`uint64`). */
  VFSUsage: number;
  /** Entries in this VFS (`uint64`). */
  VFSInodes: number;
  /** The number of the identity's VFSes, `default` included (`uint64`). */
  VFSCount: number;
  /** The identity's VFS limit in effect (`uint64`); `0` is no limit. */
  VFSLimit: number;
}

/**
 * The JSON `value` of a `mod.vfs.read_action`: the question whether `ActorID`
 * may read the VFS `(VFSID, Name)`. An app that evaluates its VFS reads it as
 * the input of `vfs.authorize`. The action fields come first, flattened as
 * astral-go's embedded `auth.Check`.
 */
export interface ReadActionValue {
  /** The nonce of the check (16 hex characters). */
  Nonce: Nonce;
  /** The identity asking for access. */
  ActorID: Identity;
  /** The identity the VFS belongs to. */
  VFSID: Identity;
  /** The VFS's name, always resolved: `DEFAULT_NAME` included, never empty. */
  Name: string;
  /**
   * The path the op names, as sent; empty for an action on the whole VFS
   * (`vfs.statfs`, and a read by object ID).
   */
  Path: string;
}

/**
 * The JSON `value` of a `mod.vfs.write_action`: the question whether `ActorID`
 * may change the VFS `(VFSID, Name)`. It does not imply a read.
 */
export interface WriteActionValue {
  /** The nonce of the check (16 hex characters). */
  Nonce: Nonce;
  /** The identity asking for access. */
  ActorID: Identity;
  /** The identity the VFS belongs to. */
  VFSID: Identity;
  /** The VFS's name, always resolved: `DEFAULT_NAME` included, never empty. */
  Name: string;
  /** The path the op names, as sent; `vfs.move` asks once for each path. */
  Path: string;
}

/**
 * The JSON `value` of a `mod.vfs.manage_action`: the question whether
 * `ActorID` may administer VFSes. It takes no constraints.
 */
export interface ManageActionValue {
  /** The nonce of the check (16 hex characters). */
  Nonce: Nonce;
  /** The identity asking for access. */
  ActorID: Identity;
  /** The identity the VFS belongs to; `null` for an op over the whole set (`vfs.volumes`). */
  VFSID: Identity | null;
  /**
   * The VFS's name. Empty for an op over the whole set (`vfs.volumes`) and
   * for an op on the identity's limits (`vfs.set_quota`).
   */
  Name: string;
}

/**
 * The JSON `value` of a `mod.vfs.ref`: one named VFS. As a member of the
 * constraints of a read or a write clause it covers that one VFS and no other
 * VFS of the same identity. Build one with `ref`.
 */
export interface RefValue {
  /** The identity the VFS belongs to; a non-zero identity. */
  VFS: Identity;
  /** The VFS's name; a valid name, never empty. */
  Name: string;
}
