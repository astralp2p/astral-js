/**
 * The bidirectional object stream returned by an accepted query.
 *
 * A {@link Stream} wraps a live {@link Session} that has already passed the
 * `query_accepted_msg` gate: it forwards objects onto the socket with
 * {@link Stream.send}, closes the socket with {@link Stream.close} (idempotent),
 * and — as an {@link AsyncIterable} — yields each inbound {@link AstralObject}
 * until the responder sends `eos` or the connection closes. This mirrors the
 * reference client's `Stream`, but drives the Phase-1 {@link Session} pipe
 * rather than a raw WebSocket.
 *
 * @module apphost/stream
 */

import type { AstralObject } from '../astral/object.js';
import { isEos } from '../astral/object.js';
import { ProtocolError } from '../astral/errors.js';
import type { Session } from './session.js';

/**
 * An async-iterable pipe over an accepted query's {@link Session}. Each iterated
 * item is an {@link AstralObject} the responder sent; iteration ends on `eos` or
 * socket close.
 */
export class Stream implements AsyncIterable<AstralObject> {
  private readonly session: Session;

  constructor(session: Session) {
    this.session = session;
  }

  /** Send an object over the stream. */
  send(o: AstralObject): void {
    this.session.send(o);
  }

  /**
   * Send `text` over the stream as one raw text frame, with no JSON envelope
   * and no terminator added.
   *
   * The node relays the bytes of an accepted query's frames to the responder
   * unchanged, so this carries an input the responder reads in a format other
   * than JSON, chosen with the query's `in` argument. `vfs.write`, for one,
   * reads `blob` chunks, which JSON cannot carry: it is queried with
   * `in=text` and sent text-encoding lines (`#[]:<base64>\n`). The answers
   * still arrive as JSON objects.
   *
   * @throws {ProtocolError} If the session's transport cannot send raw text.
   */
  sendText(text: string): void {
    if (!this.session.sendText) throw new ProtocolError('the transport cannot send raw text');
    this.session.sendText(text);
  }

  /** Close the underlying session. Idempotent (the session's `close` is). */
  close(): void {
    this.session.close();
  }

  /** Yield inbound objects until the responder sends `eos` or the socket closes. */
  async *[Symbol.asyncIterator](): AsyncGenerator<AstralObject, void, undefined> {
    for (;;) {
      const o = await this.session.recv();
      if (o === null) return;
      if (isEos(o)) return;
      yield o;
    }
  }

  /**
   * Yield **every** inbound object until the socket closes, including any `eos`
   * markers — for streams where an `eos` is a phase separator rather than the
   * end (e.g. `objects.scan?follow=true`, which sends the snapshot, an `eos`,
   * then live additions). The caller decides what each `eos` means and when to
   * stop (break out of the loop, then `close()`).
   */
  async *frames(): AsyncGenerator<AstralObject, void, undefined> {
    for (;;) {
      const o = await this.session.recv();
      if (o === null) return;
      yield o;
    }
  }
}
