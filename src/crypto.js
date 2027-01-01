import {
  constants,
  createCipheriv,
  createDecipheriv,
  createPublicKey,
  publicEncrypt,
  randomBytes,
} from 'node:crypto';
import {
  HANDSHAKE_ENCRYPT_TYPE,
  HANDSHAKE_KEY_ENCRYPT_TYPE,
  LOCO_RSA_PUBLIC_KEY_DER_B64,
} from './config.js';

export const ENCRYPT_AES_CFB = 2;
export const ENCRYPT_AES_GCM = 3;

/**
 * LOCO connection cipher.
 *
 * The first packet sent after the TCP connect is the handshake: the AES key is
 * encrypted with LOCO's RSA public key and sent along with the negotiated
 * encryption modes. Every following frame is length-prefixed and encrypted
 * with AES-128-GCM (a random 12-byte nonce per frame) or AES-128-CFB.
 */
export class LocoCipher {
  constructor({
    publicKeyDerB64 = LOCO_RSA_PUBLIC_KEY_DER_B64,
    keyFormat = 'pkcs1',
    keyEncryptType = HANDSHAKE_KEY_ENCRYPT_TYPE,
    encryptType = HANDSHAKE_ENCRYPT_TYPE,
    oaepHash = 'sha1',
    aesKey = randomBytes(16),
  } = {}) {
    this.publicKey = createPublicKey({
      key: Buffer.from(publicKeyDerB64, 'base64'),
      format: 'der',
      type: keyFormat,
    });
    this.keyEncryptType = keyEncryptType;
    this.encryptType = encryptType;
    this.oaepHash = oaepHash;
    this.aesKey = aesKey;

    if (encryptType !== ENCRYPT_AES_CFB && encryptType !== ENCRYPT_AES_GCM) {
      throw new Error('unsupported encryptType ' + encryptType);
    }
  }

  handshakePacket() {
    const wrappedKey = publicEncrypt(
      {
        key: this.publicKey,
        padding: constants.RSA_PKCS1_OAEP_PADDING,
        oaepHash: this.oaepHash,
      },
      this.aesKey,
    );
    const header = Buffer.alloc(12);
    header.writeUInt32LE(wrappedKey.length, 0);
    header.writeUInt32LE(this.keyEncryptType, 4);
    header.writeUInt32LE(this.encryptType, 8);
    return Buffer.concat([header, wrappedKey]);
  }

  encrypt(plain) {
    if (this.encryptType === ENCRYPT_AES_GCM) {
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-128-gcm', this.aesKey, nonce);
      const body = Buffer.concat([cipher.update(plain), cipher.final()]);
      const frame = Buffer.concat([nonce, body, cipher.getAuthTag()]);
      const length = Buffer.alloc(4);
      length.writeUInt32LE(frame.length, 0);
      return Buffer.concat([length, frame]);
    }

    const iv = randomBytes(16);
    const cipher = createCipheriv('aes-128-cfb', this.aesKey, iv);
    const body = Buffer.concat([cipher.update(plain), cipher.final()]);
    const length = Buffer.alloc(4);
    length.writeUInt32LE(16 + body.length, 0);
    return Buffer.concat([length, iv, body]);
  }

  /** Returns { plain, consumed } for the first complete frame, or null if more bytes are needed. */
  decodeFrame(input) {
    if (input.length < 4) return null;

    const frameLength = input.readUInt32LE(0);
    if (input.length < 4 + frameLength) return null;

    const frame = input.subarray(4, 4 + frameLength);
    let plain;

    if (this.encryptType === ENCRYPT_AES_GCM) {
      if (frameLength < 28) {
        throw new Error('GCM frame too short (' + frameLength + ')');
      }
      const decipher = createDecipheriv('aes-128-gcm', this.aesKey, frame.subarray(0, 12));
      decipher.setAuthTag(frame.subarray(frameLength - 16));
      plain = Buffer.concat([decipher.update(frame.subarray(12, frameLength - 16)), decipher.final()]);
    } else {
      const decipher = createDecipheriv('aes-128-cfb', this.aesKey, frame.subarray(0, 16));
      plain = Buffer.concat([decipher.update(frame.subarray(16)), decipher.final()]);
    }

    return { plain, consumed: 4 + frameLength };
  }
}
