/**
 * The server side of the browser's terminal channel (RFC 6455), written here so the Core needs no
 * library for it. It only ever answers a browser that this PC's own interface opened: there is no
 * client in this file and nothing here can dial out.
 *
 * Limits: a client frame must be masked, a message is at most MAX_MESSAGE bytes, control frames are
 * short and whole. Anything else closes the connection.
 */
import { createHash } from 'node:crypto';
import type { Duplex } from 'node:stream';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
export const MAX_MESSAGE = 1024 * 1024;
/** Output waiting for a slow browser; beyond this the connection is dropped, not the Core's memory. */
export const MAX_BUFFERED = 8 * 1024 * 1024;
/** Until a connection has logged in it may send only a small message and is owed almost nothing. */
export const MAX_MESSAGE_BEFORE_LOGIN = 4096;
export const MAX_BUFFERED_BEFORE_LOGIN = 64 * 1024;
/** A message may come in at most this many pieces, and no piece but the last may be empty. */
export const MAX_FRAGMENTS = 32;

export function acceptKey(key: string): string {
  return createHash('sha1').update(key + GUID).digest('base64');
}

/** The server's answer that completes the upgrade. */
export function handshakeResponse(key: string): string {
  return `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`;
}

export function validKey(key: unknown): key is string {
  return typeof key === 'string' && /^[A-Za-z0-9+/]{22}==$/.test(key);
}

/** One unmasked server frame. */
export function encodeFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  const head = len < 126 ? Buffer.alloc(2) : len < 65536 ? Buffer.alloc(4) : Buffer.alloc(10);
  head[0] = 0x80 | opcode;
  if (len < 126) head[1] = len;
  else if (len < 65536) { head[1] = 126; head.writeUInt16BE(len, 2); }
  else { head[1] = 127; head.writeBigUInt64BE(BigInt(len), 2); }
  return Buffer.concat([head, payload]);
}

export interface Frame {
  readonly fin: boolean;
  readonly opcode: number;
  readonly payload: Buffer;
}

export class ProtocolError extends Error {
  constructor(readonly code: number, message: string) { super(message); }
}

/** Incremental parser for client frames. Throws ProtocolError on anything outside the limits. */
export class FrameParser {
  private buf: Buffer = Buffer.alloc(0);
  private waiting: Buffer[] = [];
  private waitingBytes = 0;
  /** Bytes needed before the next frame can be read: nothing is copied until they are all here. */
  private need = 2;

  /** @param limit the largest frame accepted now */
  constructor(private limit = MAX_MESSAGE) {}

  setLimit(limit: number): void {
    this.limit = limit;
  }

  private more(need: number, out: Frame[]): Frame[] {
    this.need = need;
    this.waiting = this.buf.length ? [this.buf] : [];
    this.waitingBytes = this.buf.length;
    this.buf = Buffer.alloc(0);
    return out;
  }

  push(chunk: Buffer): Frame[] {
    this.waiting.push(chunk);
    this.waitingBytes += chunk.length;
    if (this.waitingBytes < this.need) return [];
    this.buf = this.waiting.length === 1 ? (this.waiting[0] as Buffer) : Buffer.concat(this.waiting);
    this.waiting = []; this.waitingBytes = 0;
    const out: Frame[] = [];
    for (;;) {
      if (this.buf.length < 2) return this.more(2, out);
      const b0 = this.buf[0] as number;
      const b1 = this.buf[1] as number;
      if (b0 & 0x70) throw new ProtocolError(1002, 'reserved bits set');
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      if (![0, 1, 2, 8, 9, 10].includes(opcode)) throw new ProtocolError(1002, 'unknown opcode');
      if (!(b1 & 0x80)) throw new ProtocolError(1002, 'client frame is not masked');
      let len = b1 & 0x7f;
      let at = 2;
      if (opcode >= 8 && (len > 125 || !fin)) throw new ProtocolError(1002, 'bad control frame');
      if (len === 126) {
        if (this.buf.length < 4) return this.more(4, out);
        len = this.buf.readUInt16BE(2); at = 4;
      } else if (len === 127) {
        if (this.buf.length < 10) return this.more(10, out);
        const big = this.buf.readBigUInt64BE(2);
        if (big > BigInt(this.limit)) throw new ProtocolError(1009, 'message too big');
        len = Number(big); at = 10;
      }
      if (len > this.limit) throw new ProtocolError(1009, 'message too big');
      if (this.buf.length < at + 4 + len) return this.more(at + 4 + len, out);
      const mask = this.buf.subarray(at, at + 4);
      const payload = Buffer.from(this.buf.subarray(at + 4, at + 4 + len));
      for (let i = 0; i < payload.length; i++) payload[i] = (payload[i] as number) ^ (mask[i & 3] as number);
      this.buf = this.buf.subarray(at + 4 + len);
      out.push({ fin, opcode, payload });
    }
  }
}

export interface WsHandlers {
  onText?: (text: string) => void;
  onClose?: () => void;
}

/** One accepted connection. */
export class WsConnection {
  private readonly parser = new FrameParser(MAX_MESSAGE_BEFORE_LOGIN);
  private maxMessage = MAX_MESSAGE_BEFORE_LOGIN;
  private maxBuffered = MAX_BUFFERED_BEFORE_LOGIN;
  private parts: Buffer[] = [];
  private partsBytes = 0;
  private partsOpcode = 0;
  private closed = false;
  private handlers: WsHandlers = {};

  constructor(private readonly socket: Duplex) {
    socket.on('data', (chunk: Buffer) => this.onData(chunk));
    socket.on('close', () => this.finish());
    socket.on('error', () => this.finish());
  }

  on(handlers: WsHandlers): void {
    this.handlers = handlers;
  }

  get open(): boolean {
    return !this.closed;
  }

  /** Called once the connection has logged in: it may now send and be owed the full amounts. */
  trust(): void {
    this.maxMessage = MAX_MESSAGE;
    this.maxBuffered = MAX_BUFFERED;
    this.parser.setLimit(MAX_MESSAGE);
  }

  private finish(): void {
    if (this.closed) return;
    this.closed = true;
    this.socket.destroy();
    this.handlers.onClose?.();
  }

  private onData(chunk: Buffer): void {
    if (this.closed) return;
    let frames: Frame[];
    try { frames = this.parser.push(chunk); } catch (e) { this.close(e instanceof ProtocolError ? e.code : 1002); return; }
    for (const f of frames) {
      if (this.closed) return;
      if (f.opcode === 8) { this.close(1000); return; }
      if (f.opcode === 9) { this.raw(10, f.payload); continue; }
      if (f.opcode === 10) continue;
      if (f.opcode === 0 ? this.parts.length === 0 : this.parts.length > 0) { this.close(1002); return; }
      if (f.opcode !== 0) this.partsOpcode = f.opcode;
      // An empty piece that is not the last, or too many pieces, is how a sender makes the server
      // hold objects for free. Neither is something a browser does.
      if ((!f.fin && f.payload.length === 0) || this.parts.length >= MAX_FRAGMENTS) { this.close(1008); return; }
      this.parts.push(f.payload);
      this.partsBytes += f.payload.length;
      if (this.partsBytes > this.maxMessage) { this.close(1009); return; }
      if (!f.fin) continue;
      const whole = this.parts.length === 1 ? (this.parts[0] as Buffer) : Buffer.concat(this.parts);
      const opcode = this.partsOpcode;
      this.parts = []; this.partsBytes = 0;
      // The interface only ever sends text. A binary message is not part of the channel.
      if (opcode !== 1) { this.close(1003); return; }
      let text: string;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(whole); } catch { this.close(1007); return; }
      this.handlers.onText?.(text);
    }
  }

  private raw(opcode: number, payload: Buffer): void {
    if (this.closed) return;
    if (this.socket.writableLength > this.maxBuffered) { this.finish(); return; }
    this.socket.write(encodeFrame(opcode, payload));
  }

  sendText(text: string): void {
    this.raw(1, Buffer.from(text, 'utf8'));
  }

  sendBinary(data: Buffer): void {
    this.raw(2, data);
  }

  ping(): void {
    this.raw(9, Buffer.alloc(0));
  }

  close(code = 1000): void {
    if (this.closed) return;
    const body = Buffer.alloc(2);
    body.writeUInt16BE(code, 0);
    try { this.socket.write(encodeFrame(8, body)); } catch { /* already gone */ }
    this.socket.end();
    this.finish();
  }
}
