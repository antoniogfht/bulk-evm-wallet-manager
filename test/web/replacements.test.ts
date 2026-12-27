/** Checks the replacements of the web version against Node.js itself. */

import * as nodeCrypto from 'node:crypto';
import { DatabaseSync as NodeDatabase } from 'node:sqlite';
import { crc32 as nodeCrc32, inflateRawSync } from 'node:zlib';
import { Buffer as WebBuffer } from 'buffer/index.js';
import { describe, expect, it } from 'vitest';
import * as webCrypto from '../../browser/shims/crypto.ts';
import { DatabaseSync } from '../../browser/shims/sqlite.ts';
import { setTimeout as delay } from '../../browser/shims/timers/promises.ts';
import { crc32, createDeflateRaw } from '../../browser/shims/zlib.ts';
import { openDb } from '../../server/core/db.ts';

const key = nodeCrypto.randomBytes(32);
const iv = nodeCrypto.randomBytes(12);
const aad = Buffer.from('bmw:v1:key:0xabc');
const text = nodeCrypto.randomBytes(1000);

interface Cipher {
  setAAD(aad: Uint8Array): unknown;
  update(data: Uint8Array): Uint8Array;
  final(): Uint8Array;
}
const finish = (c: Cipher, data: Uint8Array): Buffer => {
  c.setAAD(aad);
  return Buffer.concat([c.update(data), c.final()]);
};

describe('replacements of the web version', () => {
  it('are the ones the core uses in this test run', () => {
    const db = openDb(':memory:');
    expect(db).toBeInstanceOf(DatabaseSync);
    expect(db).not.toBeInstanceOf(NodeDatabase);
    db.close();
  });

  it('AES-256-GCM gives the same bytes as Node.js and opens its output', () => {
    const node = nodeCrypto.createCipheriv('aes-256-gcm', key, iv);
    const web = webCrypto.createCipheriv('aes-256-gcm', key, iv);
    const sealed = finish(node, text);
    expect(finish(web, text).equals(sealed)).toBe(true);
    expect(web.getAuthTag().equals(node.getAuthTag())).toBe(true);
    const back = webCrypto.createDecipheriv('aes-256-gcm', key, iv);
    back.setAuthTag(node.getAuthTag());
    expect(finish(back, sealed).equals(text)).toBe(true);
  });

  it('refuses data that was changed in any way', () => {
    const web = webCrypto.createCipheriv('aes-256-gcm', key, iv);
    const sealed = finish(web, text);
    const tag = web.getAuthTag();
    const flip = (b: Buffer): Buffer => Buffer.from(b.map((v, i) => (i === 3 ? v ^ 1 : v)));
    const open = (k: Buffer, n: Buffer, a: Buffer, t: Buffer, d: Buffer) => (): Buffer => {
      const c = webCrypto.createDecipheriv('aes-256-gcm', k, n);
      c.setAAD(a);
      c.setAuthTag(t);
      c.update(d);
      return c.final();
    };
    expect(open(key, iv, aad, tag, sealed)().equals(text)).toBe(true);
    expect(open(flip(key), iv, aad, tag, sealed)).toThrow();
    expect(open(key, flip(iv), aad, tag, sealed)).toThrow();
    expect(open(key, iv, flip(aad), tag, sealed)).toThrow();
    expect(open(key, iv, aad, flip(tag), sealed)).toThrow();
    expect(open(key, iv, aad, tag, flip(sealed))).toThrow();
    expect(open(key, iv, aad, tag.subarray(0, 8), sealed)).toThrow();
  });

  it('scrypt derives the same key as Node.js, with the strength the vault uses', async () => {
    const options = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 2 ** 17 * 8 };
    const derived = await new Promise<Buffer>((resolve, reject) =>
      webCrypto.scrypt('mật khẩu dài', iv, 32, options, (err, k) => (err ? reject(err) : resolve(k))),
    );
    expect(derived.equals(nodeCrypto.scryptSync('mật khẩu dài', iv, 32, options))).toBe(true);
  });

  it('CRC-32 matches Node.js', () => {
    for (const data of [Buffer.alloc(0), Buffer.from('a'), text]) expect(crc32(data)).toBe(nodeCrc32(data));
    // In pieces, as the Excel export does it.
    expect(crc32(text.subarray(400), crc32(text.subarray(0, 400)))).toBe(nodeCrc32(text));
  });

  it('compresses piece by piece into data that Node.js opens', async () => {
    const packer = createDeflateRaw();
    const chunks: Buffer[] = [];
    packer.on('data', (chunk) => chunks.push(chunk));
    const ended = new Promise<void>((r) => packer.once('end', r));
    for (let i = 0; i < 1000; i += 100) {
      const drained = new Promise<void>((r) => packer.once('drain', r));
      if (!packer.write(new Uint8Array(text.subarray(i, i + 100)))) await drained;
    }
    packer.end();
    await ended;
    expect(inflateRawSync(Buffer.concat(chunks)).equals(text)).toBe(true);
  });

  it('hashes, key stretching and public keys are the same as in Node.js', async () => {
    expect(webCrypto.createHash('sha256').update(text).digest()).toEqual(nodeCrypto.createHash('sha256').update(text).digest());
    for (const k of [key, 'Bitcoin seed']) {
      expect(webCrypto.createHmac('sha512', k).update(text).digest()).toEqual(nodeCrypto.createHmac('sha512', k).update(text).digest());
    }
    const stretched = await new Promise<Buffer>((resolve, reject) =>
      webCrypto.pbkdf2('some words', 'mnemonic', 2048, 64, 'sha512', (err, k) => (err ? reject(err) : resolve(k))),
    );
    expect(stretched.equals(nodeCrypto.pbkdf2Sync('some words', 'mnemonic', 2048, 64, 'sha512'))).toBe(true);
    const [web, node] = [webCrypto.createECDH('secp256k1'), nodeCrypto.createECDH('secp256k1')];
    for (const pair of [web, node]) pair.setPrivateKey(key);
    expect(web.getPublicKey(null, 'compressed').equals(node.getPublicKey(null, 'compressed'))).toBe(true);
  });

  it('the Buffer of the browser build gives the bytes the core expects', () => {
    const hex = key.toString('hex');
    expect(Buffer.from(WebBuffer.from(hex, 'hex')).equals(key)).toBe(true);
    expect(WebBuffer.from('nhãn 🙂', 'utf8').toString('utf8')).toBe('nhãn 🙂');
    const b = WebBuffer.alloc(8);
    b.writeUInt32LE(0xfedcba98, 0);
    b.writeUInt16LE(0x0800, 6);
    expect(b.toString('hex')).toBe('98badcfe00000008');
  });

  it('an aborted wait ends at once', async () => {
    const abort = new AbortController();
    const waiting = delay(60_000, undefined, { signal: abort.signal });
    abort.abort();
    await expect(waiting).rejects.toThrow(/abort/i);
    expect(await delay(1, 'done')).toBe('done');
  });
});

describe('SQLite of the web version', () => {
  const open = (): DatabaseSync => {
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY AUTOINCREMENT, a TEXT, b BLOB, n INTEGER) STRICT');
    return db;
  };

  it('returns rows, changes and row numbers like node:sqlite', () => {
    const db = open();
    const insert = db.prepare('INSERT INTO t (a, b, n) VALUES (?, ?, ?)');
    expect(insert.run('x', new Uint8Array([1, 2]), 1_766_000_000_000)).toEqual({ changes: 1, lastInsertRowid: 1 });
    expect(insert.run(null, null, null).lastInsertRowid).toBe(2);
    expect(db.prepare('SELECT a, b, n FROM t WHERE id = ?').get(1)).toEqual({ a: 'x', b: new Uint8Array([1, 2]), n: 1_766_000_000_000 });
    expect(db.prepare('SELECT a FROM t WHERE id = ?').get(99)).toBeUndefined();
    expect(db.prepare('SELECT id FROM t ORDER BY id').all()).toEqual([{ id: 1 }, { id: 2 }]);
    expect(db.prepare('UPDATE t SET a = ?').run('y').changes).toBe(2);
    db.close();
  });

  it('does not keep old parameters and refuses values node:sqlite refuses', () => {
    const db = open();
    const insert = db.prepare('INSERT INTO t (a, n) VALUES (?, ?)');
    insert.run('secret', 5);
    insert.run('only one');
    expect(db.prepare('SELECT n FROM t WHERE id = 2').get()).toEqual({ n: null });
    expect(() => insert.run(undefined as unknown as string, 1)).toThrow();
    expect(() => insert.run(true as unknown as number, 1)).toThrow();
    expect(() => insert.run('x', 'not a number')).toThrow();
    // The statement can still be used after an error.
    expect(insert.run('z', 1).changes).toBe(1);
    db.close();
  });

  it('adds up amounts of any size, separately for every group', () => {
    const db = openDb(':memory:');
    db.exec('CREATE TABLE amounts (g TEXT, a TEXT, b TEXT)');
    const insert = db.prepare('INSERT INTO amounts VALUES (?, ?, ?)');
    const big = 2n ** 200n;
    for (let i = 0; i < 30; i++) insert.run(`g${i % 3}`, String(big + BigInt(i)), i % 2 ? null : '1');
    const rows = db.prepare('SELECT g, sum_units(a) AS a, sum_units(b) AS b FROM amounts GROUP BY g ORDER BY g').all();
    expect(rows).toEqual([0, 1, 2].map((g) => ({ g: `g${g}`, a: String(big * 10n + BigInt(135 + 10 * g)), b: '5' })));
    expect(db.prepare('SELECT sum_units(a) AS a FROM amounts WHERE 0').get()).toEqual({ a: '0' });
    expect([...db.prepare('SELECT DISTINCT g FROM amounts ORDER BY g').iterate()]).toHaveLength(3);
    db.close();
  });

  it('keeps working after more statements than it caches', () => {
    const db = open();
    const first = db.prepare('SELECT 0 AS v');
    for (let i = 1; i <= 500; i++) expect(db.prepare(`SELECT ${i} AS v`).get()).toEqual({ v: i });
    expect(first.get()).toEqual({ v: 0 });
    db.close();
  });
});
