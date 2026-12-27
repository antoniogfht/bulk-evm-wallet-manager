/** The part of `node:worker_threads` that `derive.ts` and its thread use, on top of the workers of the browser. */

type Listener = (value: never) => void;

export class Worker {
  readonly #worker: globalThis.Worker;

  constructor(url: URL | string) {
    this.#worker = new globalThis.Worker(url, { type: 'module' });
  }

  /** A browser does not report that a worker has ended, so 'exit' never comes. */
  once(event: 'message' | 'error' | 'exit', fn: Listener): void {
    if (event === 'message') this.#worker.addEventListener('message', (e: MessageEvent) => fn(e.data as never), { once: true });
    if (event === 'error') {
      this.#worker.addEventListener(
        'error',
        (e) => {
          e.preventDefault();
          fn(new Error(e.message || 'The worker could not start') as never);
        },
        { once: true },
      );
    }
  }

  postMessage(value: unknown, transfer: Transferable[]): void {
    this.#worker.postMessage(value, transfer);
  }

  terminate(): void {
    this.#worker.terminate();
  }
}

/** The side of the thread. */
export const parentPort = {
  once(_event: 'message', fn: Listener): void {
    self.addEventListener('message', (e: MessageEvent) => fn(e.data as never), { once: true });
  },
  postMessage(value: unknown): void {
    self.postMessage(value);
  },
};
