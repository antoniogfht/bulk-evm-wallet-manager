/**
 * From a seed phrase (BIP39, English) to the private keys of its wallets, on the path m/44'/60'/0'/0/n that MetaMask,
 * Rabby, Trust Wallet and most other EVM wallets use.
 *
 * Works on buffers that can be wiped, like `signer.ts`. The tests compare the result with viem.
 */

import { createECDH, createHash, createHmac, pbkdf2 } from 'node:crypto';
import { promisify } from 'node:util';
import { english } from 'viem/accounts';

const WORD_INDEX = new Map(english.map((w, i) => [w, i]));
const ROUNDS = 2048;
const HARDENED = 0x80000000;
const ACCOUNT_PATH = [44 + HARDENED, 60 + HARDENED, HARDENED, 0];
/** Order of the secp256k1 group. */
const ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
/** Wallets worked out in one go, about 20 ms. */
const SLICE = 1000;

export const isPhraseWord = (word: string): boolean => WORD_INDEX.has(word);
export const isPhraseLength = (n: number): boolean => n >= 12 && n <= 24 && n % 3 === 0;

/** The last word holds a checksum, which finds most wrong or swapped words. All words have to be in the list. */
export function hasValidChecksum(words: string[]): boolean {
  const bits = words.map((w) => (WORD_INDEX.get(w) as number).toString(2).padStart(11, '0')).join('');
  const checkLength = words.length / 3;
  const entropy = Buffer.from((bits.slice(0, -checkLength).match(/.{8}/g) ?? []).map((b) => Number.parseInt(b, 2)));
  const first = createHash('sha256').update(entropy).digest()[0] as number;
  entropy.fill(0);
  return first.toString(2).padStart(8, '0').slice(0, checkLength) === bits.slice(-checkLength);
}

const stretch = promisify(pbkdf2);

/** One step of BIP32. A node is 64 bytes: the private key and the chain code. */
function child(node: Buffer, publicKey: Buffer | null, index: number): Buffer {
  const data = Buffer.alloc(37);
  if (index >= HARDENED) node.copy(data, 1, 0, 32);
  else (publicKey as Buffer).copy(data);
  data.writeUInt32BE(index, 33);
  const next = createHmac('sha512', node.subarray(32)).update(data).digest();
  data.fill(0);
  const tweak = BigInt(`0x${next.toString('hex', 0, 32)}`);
  const key = (tweak + BigInt(`0x${node.toString('hex', 0, 32)}`)) % ORDER;
  // BIP32 skips such a number. Its chance is about 1 in 2^127.
  if (tweak >= ORDER || key === 0n) throw new Error('This seed phrase gives an invalid private key');
  next.write(key.toString(16).padStart(64, '0'), 0, 32, 'hex');
  return next;
}

function publicKeyOf(node: Buffer): Buffer {
  const pair = createECDH('secp256k1');
  pair.setPrivateKey(node.subarray(0, 32));
  return pair.getPublicKey(null, 'compressed');
}

/** The private keys of the first `count` wallets. The caller wipes them. */
export async function phraseKeys(words: string[], count: number): Promise<Buffer[]> {
  // The slow step, about one millisecond, runs outside the main thread.
  const seed = await stretch(words.join(' '), 'mnemonic', ROUNDS, 64, 'sha512');
  let node: Buffer = createHmac('sha512', 'Bitcoin seed').update(seed).digest();
  seed.fill(0);
  for (const index of ACCOUNT_PATH) {
    const next = child(node, index >= HARDENED ? null : publicKeyOf(node), index);
    node.fill(0);
    node = next;
  }
  const publicKey = publicKeyOf(node);
  const keys: Buffer[] = [];
  for (let i = 0; i < count; i++) {
    if (i % SLICE === SLICE - 1) await new Promise((next) => setImmediate(next));
    const wallet = child(node, publicKey, i);
    keys.push(Buffer.from(wallet.subarray(0, 32)));
    wallet.fill(0);
  }
  node.fill(0);
  return keys;
}
