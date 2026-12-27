/** Node.js globals the core expects. Must be the first import of the worker. */

import { Buffer } from 'buffer';

/** The console is the only log of the web version. `logger.ts` has already removed keys, hashes and URLs. */
// eslint-disable-next-line no-console
const print = { write: (line: string): void => console.info(line.trimEnd()) };

/** Gives way to messages that are waiting. Unlike a timer, it is not slowed down in a tab in the background. */
const { port1, port2 } = new MessageChannel();
const waiting: (() => void)[] = [];
port1.onmessage = () => waiting.shift()?.();
const setImmediate = (fn: () => void): void => {
  waiting.push(fn);
  port2.postMessage(null);
};

Object.assign(globalThis, { Buffer, setImmediate, process: { env: {}, stdout: print, stderr: print } });
