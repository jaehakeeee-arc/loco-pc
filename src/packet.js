import { BSON } from 'bson';

// LOCO packet header:
//   0..3   packetId (uint32 LE)
//   4..5   statusCode (int16 LE)
//   6..16  method (11 bytes, ASCII, NUL padded)
//   17     bodyType (0 = BSON)
//   18..21 bodyLength (uint32 LE)
export const HEADER_SIZE = 22;

export function encodePacket({ packetId, statusCode = 0, method, bodyType = 0, body = {} }) {
  if (method.length > 11) {
    throw new Error('method too long: ' + method);
  }

  const payload = Buffer.from(BSON.serialize(body));
  const header = Buffer.alloc(HEADER_SIZE);
  header.writeUInt32LE(packetId >>> 0, 0);
  header.writeInt16LE(statusCode, 4);
  header.write(method, 6, 'ascii');
  header.writeUInt8(bodyType, 17);
  header.writeUInt32LE(payload.length, 18);
  return Buffer.concat([header, payload]);
}

export function decodePacket(buffer) {
  if (buffer.length < HEADER_SIZE) return null;

  const bodyLength = buffer.readUInt32LE(18);
  const total = HEADER_SIZE + bodyLength;
  if (buffer.length < total) return null;

  const methodField = buffer.subarray(6, 17);
  const nul = methodField.indexOf(0);
  const method = methodField.subarray(0, nul === -1 ? 11 : nul).toString('ascii');
  const bodyType = buffer.readUInt8(17);

  let body = {};
  if (bodyType === 0 && bodyLength > 0) {
    body = BSON.deserialize(buffer.subarray(HEADER_SIZE, total), { useBigInt64: true });
  }

  return {
    packet: {
      packetId: buffer.readUInt32LE(0),
      statusCode: buffer.readInt16LE(4),
      method,
      bodyType,
      body,
    },
    consumed: total,
  };
}
