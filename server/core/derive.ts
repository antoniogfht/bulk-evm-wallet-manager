/**
 * Works out the addresses of many private keys. One key takes about a quarter of a millisecond, so tens of thousands of
 * them would stop the whole app for many seconds. Threads share the work instead.
 */

import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';
import type { Address } from '../../shared/types.ts';
import { log } from './logger.ts';
import { errorMessage } from './errors.ts';
import { addressFromKey } from './signer.ts';

const KEY_LEN = 32;
/** Starting a thread takes longer than this many keys. */
const KEYS_PER_WORKER = 500;
const MAX_WORKERS = 8;
/** Keys handled in one go without a thread, about 25 ms. */
const SLICE = 100;

/** The addresses in the order of the keys. The keys themselves are left as they are. */
export async function deriveAddresses(keys: readonly Uint8Array[]): Promise<Address[]> {
  const workers = Math.min(MAX_WORKERS, Math.max(1, availableParallelism() - 1), Math.floor(keys.length / KEYS_PER_WORKER));
  if (workers < 1) return deriveHere(keys);
  const share = Math.ceil(keys.length / workers);
  const parts = Array.from({ length: workers }, (_, i) => keys.slice(i * share, (i + 1) * share));
  return (
    await Promise.all(
      parts.map((part) =>
        deriveInWorker(part).catch((err: unknown) => {
          log.warn(`A thread could not work out addresses, continuing without it: ${errorMessage(err)}`);
          return deriveHere(part);
        }),
      ),
    )
  ).flat();
}

function deriveInWorker(keys: readonly Uint8Array[]): Promise<Address[]> {
  const packed = new Uint8Array(keys.length * KEY_LEN);
  keys.forEach((key, i) => packed.set(key, i * KEY_LEN));
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./deriveWorker.ts', import.meta.url));
    worker.once('message', (addresses: Address[]) => {
      if (addresses.length === keys.length) resolve(addresses);
      else reject(new Error('The thread returned an incomplete answer'));
      void worker.terminate();
    });
    worker.once('error', reject);
    worker.once('exit', () => reject(new Error('The thread ended without an answer')));
    // Handed over and not copied, so the thread holds the only packed copy and wipes it.
    worker.postMessage(packed, [packed.buffer]);
  });
}

async function deriveHere(keys: readonly Uint8Array[]): Promise<Address[]> {
  const addresses: Address[] = [];
  for (const key of keys) {
    if (addresses.length % SLICE === SLICE - 1) await new Promise((next) => setImmediate(next));
    addresses.push(addressFromKey(key));
  }
  return addresses;
}
