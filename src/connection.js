import { EventEmitter } from 'node:events';
import net from 'node:net';
import tls from 'node:tls';
import { REQUEST_TIMEOUT_MS } from './config.js';
import { decodePacket, encodePacket } from './packet.js';

// Methods that must not be delayed (handshake/auth/heartbeat) and methods paced by SendScheduler.
const UNPACED = new Set(['GETCONF', 'CHECKIN', 'LOGINLIST', 'PING', 'WRITE']);

// Shared pacing for auxiliary LOCO requests (CHATINFO, GETMEM, KICKMEM, REWRITE, SETMETA ...).
// Prevents a script loop from hammering the server with admin queries.
const pacer = {
  chain: Promise.resolve(),
  last: 0,
  queued: 0,
  schedule(fn) {
    const run = async () => {
      const now = Date.now();
      const wait = Math.max(0, this.last + (350 + Math.random() * 450) - now);
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      this.last = Date.now();
      return fn();
    };
    this.queued++;
    const p = this.chain.then(run, run).finally(() => { this.queued--; });
    this.chain = p.catch(() => {});
    return p;
  },
};

export class LocoConnection extends EventEmitter {
  constructor(socket, cipher = null) {
    super();
    this.socket = socket;
    this.cipher = cipher;
    this.raw = Buffer.alloc(0);
    this.plain = Buffer.alloc(0);
    this.nextId = 1;
    this.pending = new Map();
    this.closed = false;
    socket.on('data', (chunk) => this.#onData(chunk));
    socket.on('close', (hadError) => this.#onClose(hadError));
    socket.on('error', (err) => this.emit('error', err));
  }

  static connectTls(host, port, { timeoutMs = 10000, tlsOptions = {} } = {}) {
    return new Promise((resolve, reject) => {
      const socket = tls.connect({ host, port, servername: host, ...tlsOptions });
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error('TLS connect timeout ' + host + ':' + port));
      }, timeoutMs);
      socket.once('secureConnect', () => {
        clearTimeout(timer);
        socket.removeListener('error', reject);
        resolve(new LocoConnection(socket));
      });
      socket.once('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  static connectSecure(host, port, cipher, { timeoutMs = 10000 } = {}) {
    return new Promise((resolve, reject) => {
      const socket = net.connect({ host, port });
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error('TCP connect timeout ' + host + ':' + port));
      }, timeoutMs);
      socket.once('connect', () => {
        clearTimeout(timer);
        socket.removeListener('error', reject);
        socket.setKeepAlive(true, 30000);
        socket.setNoDelay(true);
        const conn = new LocoConnection(socket, cipher);
        socket.write(cipher.handshakePacket());
        resolve(conn);
      });
      socket.once('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  request(method, body = {}, { timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
    if (this.closed) return Promise.reject(new Error('connection closed'));
    if (!UNPACED.has(method)) {
      if (pacer.queued > 200) {
        return Promise.reject(new Error('LOCO request queue full (' + method + ')'));
      }
      return pacer.schedule(() => this.#send(method, body, timeoutMs));
    }
    return this.#send(method, body, timeoutMs);
  }

  #send(method, body, timeoutMs) {
    if (this.closed) return Promise.reject(new Error('connection closed'));
    const packetId = this.nextId++;
    const packet = encodePacket({ packetId, method, body });
    const frame = this.cipher ? this.cipher.encrypt(packet) : packet;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(packetId);
        reject(new Error('LOCO ' + method + ' timed out after ' + timeoutMs + 'ms'));
      }, timeoutMs);
      this.pending.set(packetId, { method, resolve, reject, timer });
      this.socket.write(frame, (err) => {
        if (err) {
          clearTimeout(timer);
          this.pending.delete(packetId);
          reject(err);
        }
      });
    });
  }

  close() {
    this.closed = true;
    this.socket.destroy();
  }

  #onData(chunk) {
    this.raw = Buffer.concat([this.raw, chunk]);
    try {
      if (this.cipher) {
        let f;
        while ((f = this.cipher.decodeFrame(this.raw))) {
          this.raw = this.raw.subarray(f.consumed);
          this.plain = Buffer.concat([this.plain, f.plain]);
        }
      } else {
        this.plain = Buffer.concat([this.plain, this.raw]);
        this.raw = Buffer.alloc(0);
      }
      let p;
      while ((p = decodePacket(this.plain))) {
        this.plain = this.plain.subarray(p.consumed);
        this.#dispatch(p.packet);
      }
    } catch (e) {
      this.emit('error', e);
      this.close();
    }
  }

  #dispatch(packet) {
    const slot = this.pending.get(packet.packetId);
    if (slot && slot.method === packet.method) {
      clearTimeout(slot.timer);
      this.pending.delete(packet.packetId);
      slot.resolve(packet);
    } else {
      this.emit('push', packet);
    }
  }

  #onClose(hadError) {
    this.closed = true;
    for (const [, slot] of this.pending) {
      clearTimeout(slot.timer);
      slot.reject(new Error('connection closed'));
    }
    this.pending.clear();
    this.emit('close', hadError);
  }
}
