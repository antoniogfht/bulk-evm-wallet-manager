/** Thread of `derive.ts`: gets private keys packed into one buffer, wipes them and answers with their addresses. */

import { parentPort } from 'node:worker_threads';
import type { Address } from '../../shared/types.ts';
import { addressFromKey } from './signer.ts';

const KEY_LEN = 32;

parentPort?.once('message', (packed: Uint8Array) => {
  let addresses: Address[];
  try {
    addresses = Array.from({ length: packed.length / KEY_LEN }, (_, i) => addressFromKey(packed.subarray(i * KEY_LEN, (i + 1) * KEY_LEN)));
  } finally {
    packed.fill(0);
  }
  parentPort?.postMessage(addresses);
});
