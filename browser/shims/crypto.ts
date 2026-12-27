/**
 * The part of `node:crypto` the core uses, for the web version.
 *
 * WebCrypto offers AES-GCM only as asynchronous calls and has no scrypt, so both come from the audited noble
 * libraries, as do the hashes and elliptic curve steps that turn a seed phrase into keys. Random numbers come from the browser. A vault written here can be opened by Node.js and the other
 * way round; the tests check that.
 */

import { gcm } from '@noble/ciphers/aes';
import { secp256k1 } from '@noble/curves/secp256k1';
import { hmac } from '@noble/hashes/hmac';
import { scryptAsync } from '@noble/hashes/scrypt';
import { sha256, sha512 } from '@noble/hashes/sha2';

const TAG_LENGTH = 16;

export function randomBytes(size: number): Buffer {
  const out = Buffer.alloc(size);
  crypto.getRandomValues(out);
  return out;
}

export const randomUUID = (): string => crypto.randomUUID();

export interface ScryptOptions {
  N: number;
  r: number;
  p: number;
  maxmem: number;
}

export function scrypt(
  password: string,
  salt: Uint8Array,
  keyLength: number,
  options: ScryptOptions,
  done: (err: Error | null, key: Buffer) => void,
): void {
  scryptAsync(password, salt, { ...options, dkLen: keyLength }).then(
    (key) => done(null, Buffer.from(key.buffer, key.byteOffset, key.length)),
    (err: unknown) => done(err instanceof Error ? err : new Error('scrypt failed'), Buffer.alloc(0)),
  );
}

/** Same calls as the Node.js ciphers, for one single `update`: AES-GCM runs as a whole in `final`. */
class Gcm {
  readonly #key: Uint8Array;
  readonly #iv: Uint8Array;
  readonly #encrypt: boolean;
  #aad: Uint8Array | undefined;
  #input: Uint8Array | null = null;
  #tag: Uint8Array | null = null;

  constructor(algorithm: string, key: Uint8Array, iv: Uint8Array, encrypt: boolean) {
    if (algorithm !== 'aes-256-gcm' || key.length !== 32 || iv.length !== 12) throw new Error('Unsupported cipher');
    this.#key = key;
    this.#iv = iv;
    this.#encrypt = encrypt;
  }

  setAAD(aad: Uint8Array): void {
    this.#aad = aad;
  }

  setAuthTag(tag: Uint8Array): void {
    if (tag.length !== TAG_LENGTH) throw new Error('Invalid authentication tag length');
    this.#tag = tag;
  }

  getAuthTag(): Buffer {
    if (!this.#tag) throw new Error('No authentication tag yet');
    return Buffer.from(this.#tag);
  }

  update(input: Uint8Array): Buffer {
    if (this.#input) throw new Error('Only one update is supported');
    this.#input = input;
    return Buffer.alloc(0);
  }

  final(): Buffer {
    if (!this.#input) throw new Error('No data');
    const cipher = gcm(this.#key, this.#iv, this.#aad);
    if (this.#encrypt) {
      const sealed = cipher.encrypt(this.#input);
      this.#tag = sealed.slice(-TAG_LENGTH);
      return Buffer.from(sealed.buffer, sealed.byteOffset, sealed.length - TAG_LENGTH);
    }
    if (!this.#tag) throw new Error('No authentication tag');
    // Throws when the data, the tag or the additional data was changed.
    const plain = cipher.decrypt(Buffer.concat([this.#input, this.#tag]));
    return Buffer.from(plain.buffer, plain.byteOffset, plain.length);
  }
}

export const createCipheriv = (algorithm: string, key: Uint8Array, iv: Uint8Array): Gcm => new Gcm(algorithm, key, iv, true);
export const createDecipheriv = (algorithm: string, key: Uint8Array, iv: Uint8Array): Gcm => new Gcm(algorithm, key, iv, false);

/** One `update`, then `digest`. */
const oneShot = (run: (data: Uint8Array) => Uint8Array): { update(data: Uint8Array): { digest(): Buffer } } => ({
  update: (data) => ({ digest: () => Buffer.from(run(data)) }),
});

export function createHash(algorithm: 'sha256'): ReturnType<typeof oneShot> {
  if (algorithm !== 'sha256') throw new Error('Unsupported hash');
  return oneShot(sha256);
}

export function createHmac(algorithm: 'sha512', key: Uint8Array | string): ReturnType<typeof oneShot> {
  if (algorithm !== 'sha512') throw new Error('Unsupported hash');
  return oneShot((data) => hmac(sha512, key, data));
}

export function createECDH(curve: 'secp256k1'): { setPrivateKey(key: Uint8Array): void; getPublicKey(encoding: null, format: 'compressed'): Buffer } {
  if (curve !== 'secp256k1') throw new Error('Unsupported curve');
  let secret = new Uint8Array(0);
  return {
    setPrivateKey(key) {
      secret = key as Uint8Array<ArrayBuffer>;
    },
    getPublicKey: () => Buffer.from(secp256k1.getPublicKey(secret, true)),
  };
}

/** WebCrypto does this step outside the thread of the worker, and much faster than JavaScript. */
export function pbkdf2(
  password: string,
  salt: string,
  iterations: number,
  keyLength: number,
  _digest: 'sha512',
  done: (err: Error | null, key: Buffer) => void,
): void {
  const bytes = (text: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(text);
  const derive = async (): Promise<Buffer> => {
    const key = await crypto.subtle.importKey('raw', bytes(password), 'PBKDF2', false, ['deriveBits']);
    return Buffer.from(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-512', salt: bytes(salt), iterations }, key, keyLength * 8));
  };
  derive().then(
    (key) => done(null, key),
    (err: unknown) => done(err instanceof Error ? err : new Error('PBKDF2 failed'), Buffer.alloc(0)),
  );
}
