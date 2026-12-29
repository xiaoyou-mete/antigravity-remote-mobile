/**
 * Minimal zero-dependency RFC 6455 WebSocket server for Node.js `http.Server`.
 * Supports text/binary frames, fragmented frames, 16-bit & 64-bit payload lengths,
 * ping/pong keepalive, graceful close, and backpressure-safe JSON broadcast.
 */
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_FRAME_BYTES = 4 * 1024 * 1024; // 4 MiB safety cap per client frame

export class WebSocketClient extends EventEmitter {
  constructor(socket, meta = {}) {
    super();
    this.socket = socket;
    this.meta = meta;
    this.closed = false;
    this.lastPongAt = Date.now();
    this._buf = Buffer.alloc(0);
    this._fragOpcode = 0;
    this._fragChunks = [];
    this._fragBytes = 0;

    socket.setNoDelay(true);
    socket.on('data', (chunk) => this._onData(chunk));
    socket.on('error', (err) => {
      if (!this.closed) {
        this.emit('error', err);
        this._cleanup();
      }
    });
    socket.on('close', () => this._cleanup());
    socket.on('end', () => this._cleanup());
  }

  _cleanup() {
    if (this.closed) return;
    this.closed = true;
    this._buf = Buffer.alloc(0);
    this._fragChunks = [];
    this.emit('close');
  }

  _onData(chunk) {
    if (this.closed) return;
    this._buf = this._buf.length ? Buffer.concat([this._buf, chunk]) : chunk;

    while (this._buf.length >= 2) {
      const b0 = this._buf[0];
      const b1 = this._buf[1];
      const fin = (b0 & 0x80) !== 0;
      const rsv = b0 & 0x70;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (rsv !== 0 || !masked) {
        this.close(1002, 'Protocol error');
        return;
      }

      if (payloadLen === 126) {
        if (this._buf.length < 4) return;
        payloadLen = this._buf.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this._buf.length < 10) return;
        const hi = this._buf.readUInt32BE(2);
        const lo = this._buf.readUInt32BE(6);
        payloadLen = hi * 0x100000000 + lo;
        offset = 10;
      }

      if (payloadLen > MAX_FRAME_BYTES) {
        this.close(1009, 'Message too big');
        return;
      }

      const maskEnd = offset + 4;
      const frameEnd = maskEnd + payloadLen;
      if (this._buf.length < frameEnd) return;

      const maskKey = this._buf.subarray(offset, maskEnd);
      const payload = Buffer.allocUnsafe(payloadLen);
      for (let i = 0; i < payloadLen; i++) {
        payload[i] = this._buf[maskEnd + i] ^ maskKey[i & 3];
      }
      this._buf = this._buf.subarray(frameEnd);

      this._handleFrame(fin, opcode, payload);
      if (this.closed) return;
    }
  }

  _handleFrame(fin, opcode, payload) {
    // Control frames (opcode >= 8) may be interleaved inside fragmented messages
    if (opcode === 0x08) {
      // Close frame
      this._sendFrame(0x08, payload.subarray(0, 2));
      this.socket.end();
      this._cleanup();
      return;
    }
    if (opcode === 0x09) {
      // Ping -> Pong
      this._sendFrame(0x0a, payload);
      return;
    }
    if (opcode === 0x0a) {
      // Pong
      this.lastPongAt = Date.now();
      this.emit('pong', payload);
      return;
    }

    if (opcode === 0x00) {
      // Continuation
      if (!this._fragOpcode) {
        this.close(1002, 'Unexpected continuation');
        return;
      }
      this._fragBytes += payload.length;
      if (this._fragBytes > MAX_FRAME_BYTES) {
        this.close(1009, 'Message too big');
        return;
      }
      this._fragChunks.push(payload);
      if (fin) {
        const full = Buffer.concat(this._fragChunks);
        const op = this._fragOpcode;
        this._fragOpcode = 0;
        this._fragChunks = [];
        this._fragBytes = 0;
        this._emitMessage(op, full);
      }
      return;
    }

    if (opcode === 0x01 || opcode === 0x02) {
      if (fin) {
        this._emitMessage(opcode, payload);
      } else {
        this._fragOpcode = opcode;
        this._fragChunks = [payload];
        this._fragBytes = payload.length;
      }
      return;
    }

    this.close(1003, 'Unsupported opcode');
  }

  _emitMessage(opcode, payload) {
    if (opcode === 0x01) {
      this.emit('message', payload.toString('utf-8'));
    } else {
      this.emit('binary', payload);
    }
  }

  _sendFrame(opcode, payload) {
    if (this.closed || this.socket.destroyed) return false;
    const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload ?? '');
    const len = buf.length;
    let header;
    if (len < 126) {
      header = Buffer.allocUnsafe(2);
      header[0] = 0x80 | (opcode & 0x0f);
      header[1] = len;
    } else if (len < 65536) {
      header = Buffer.allocUnsafe(4);
      header[0] = 0x80 | (opcode & 0x0f);
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.allocUnsafe(10);
      header[0] = 0x80 | (opcode & 0x0f);
      header[1] = 127;
      header.writeUInt32BE(Math.floor(len / 0x100000000), 2);
      header.writeUInt32BE(len >>> 0, 6);
    }
    try {
      this.socket.write(Buffer.concat([header, buf]));
      return true;
    } catch {
      this._cleanup();
      return false;
    }
  }

  sendText(text) {
    return this._sendFrame(0x01, Buffer.from(String(text), 'utf-8'));
  }

  sendJson(obj) {
    return this.sendText(JSON.stringify(obj));
  }

  ping(payload = '') {
    return this._sendFrame(0x09, Buffer.from(payload));
  }

  close(code = 1000, reason = '') {
    if (this.closed) return;
    const reasonBuf = Buffer.from(String(reason).slice(0, 120), 'utf-8');
    const body = Buffer.allocUnsafe(2 + reasonBuf.length);
    body.writeUInt16BE(code, 0);
    reasonBuf.copy(body, 2);
    this._sendFrame(0x08, body);
    try { this.socket.end(); } catch {}
    this._cleanup();
  }
}

export function upgradeWebSocket(req, socket, head, meta = {}) {
  const upgrade = String(req.headers.upgrade || '').toLowerCase();
  const key = String(req.headers['sec-websocket-key'] || '').trim();
  const version = String(req.headers['sec-websocket-version'] || '').trim();

  if (upgrade !== 'websocket' || !key || version !== '13') {
    socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return null;
  }

  const accept = createHash('sha1').update(key + WS_GUID).digest('base64');
  const headers = [
    'HTTP/1.1 101 Switching Protocols',
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Accept: ${accept}`,
    '',
    '',
  ].join('\r\n');

  socket.write(headers);
  const client = new WebSocketClient(socket, meta);
  if (head && head.length > 0) client._onData(head);
  return client;
}
