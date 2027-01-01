import test from 'node:test';
import assert from 'node:assert/strict';
import { Long } from 'bson';
import { encodePacket, decodePacket, HEADER_SIZE } from '../src/packet.js';
import { LocoCipher } from '../src/crypto.js';

test('encodePacket / decodePacket roundtrip with BSON Long', () => {
  const frame = encodePacket({
    packetId: 42,
    method: 'WRITE',
    body: { chatId: Long.fromString('1234567890123456789'), msg: '안녕', type: 1 },
  });
  assert.equal(frame.readUInt32LE(0), 42);
  assert.equal(frame.subarray(6, 17).toString('ascii').replace(/\0+$/, ''), 'WRITE');

  const decoded = decodePacket(frame);
  assert.ok(decoded);
  assert.equal(decoded.consumed, frame.length);
  assert.equal(decoded.packet.method, 'WRITE');
  assert.equal(decoded.packet.statusCode, 0);
  assert.equal(String(decoded.packet.body.chatId), '1234567890123456789');
  assert.equal(decoded.packet.body.msg, '안녕');
});

test('decodePacket waits for a complete frame', () => {
  const frame = encodePacket({ packetId: 1, method: 'PING' });
  assert.equal(decodePacket(frame.subarray(0, HEADER_SIZE - 1)), null);
  assert.equal(decodePacket(frame.subarray(0, frame.length - 1)), null);
  assert.ok(decodePacket(frame));
});

test('LocoCipher AES-GCM frames roundtrip and split across chunks', () => {
  const cipher = new LocoCipher();
  assert.equal(cipher.handshakePacket().readUInt32LE(8), 3);

  const plain = encodePacket({ packetId: 7, method: 'MSG', body: { text: 'hello' } });
  const encrypted = cipher.encrypt(plain);

  // Simulate partial TCP reads.
  assert.equal(cipher.decodeFrame(encrypted.subarray(0, 5)), null);
  const decoded = cipher.decodeFrame(encrypted);
  assert.ok(decoded);
  assert.equal(decoded.consumed, encrypted.length);

  const packet = decodePacket(decoded.plain);
  assert.equal(packet.packet.method, 'MSG');
  assert.equal(packet.packet.body.text, 'hello');
});
