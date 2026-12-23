// api/vfs/consts — vfs op strings, wire type tags, constants and refusal texts, one source of truth.
//
// Mirrors astral-go api/vfs (module.go, entry.go, name.go, errors.go).

/** The `vfs.*` operation names, sent as the op of a vfs query. */
export const Ops = {
  volumes: 'vfs.volumes',
  create: 'vfs.create',
  setQuota: 'vfs.set_quota',
  setEvaluator: 'vfs.set_evaluator',
  ls: 'vfs.ls',
  stat: 'vfs.stat',
  statfs: 'vfs.statfs',
  /**
   * Answers the raw bytes of a file, which `astral.json.v1` cannot carry, so
   * the {@link Vfs} client has no method for it (see the module notes).
   */
  read: 'vfs.read',
  write: 'vfs.write',
  mkdir: 'vfs.mkdir',
  move: 'vfs.move',
  remove: 'vfs.remove',
  touch: 'vfs.touch',
  chtimes: 'vfs.chtimes',
  /**
   * The default op of an evaluator. An app serves it for every VFS of its
   * identity and the node for its `default` VFS; the {@link Vfs} client does
   * not call it.
   */
  authorize: 'vfs.authorize',
} as const;

/** Wire type tags of the vfs protocol objects. */
export const Types = {
  entry: 'mod.vfs.entry',
  info: 'mod.vfs.info',
  readAction: 'mod.vfs.read_action',
  writeAction: 'mod.vfs.write_action',
  manageAction: 'mod.vfs.manage_action',
  ownerRole: 'mod.vfs.owner_role',
  /** A permit constraint that covers one named VFS of an identity. */
  ref: 'mod.vfs.ref',
  /** The sentinel that ends the content of a `vfs.write` and commits it. */
  commitMsg: 'mod.objects.commit_msg',
} as const;

/** The name of the VFS an op acts on when the caller names none. */
export const DEFAULT_NAME = 'default';

/** The longest VFS name, and the longest entry name, in UTF-8 bytes. */
export const MAX_NAME_LEN = 255;

/**
 * Bit 0 of `mod.vfs.entry` `Flags`: set for a folder and clear for a file.
 * Bits 1 to 15 are zero in this version.
 */
export const FLAG_FOLDER = 1;

/**
 * The most content bytes `Vfs.write` puts in one `blob` chunk: 32 KiB, 43692
 * characters of Base64 in one text frame.
 */
export const WRITE_CHUNK_SIZE = 32 * 1024;

/**
 * The `error_message` texts of the vfs refusals, surfaced as the message of a
 * `RemoteError`.
 */
export const Refusals = {
  notPermitted: 'not permitted',
  noSuchVfs: 'no such vfs',
  /** A `name` that breaks the rules of a name; an empty name included. */
  invalidName: 'invalid name',
  invalidPath: 'invalid path',
  notFound: 'not found',
  notAFolder: 'not a folder',
  isAFolder: 'is a folder',
  alreadyExists: 'already exists',
  folderNotEmpty: 'folder not empty',
  /** A change that would take the identity's bytes over its byte limit. */
  quotaExceeded: 'quota exceeded',
  /** A change that would take the identity's inodes over its inode limit. */
  noInodesLeft: 'no inodes left',
  /**
   * A new VFS for an identity that already holds as many VFSes as its VFS
   * limit; nothing is created.
   */
  noVfsesLeft: 'no vfses left',
  invalidTime: 'invalid time',
  noStorage: 'no storage',
  invalidEndpoint: 'invalid endpoint',
} as const;
