const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});

/** `value` is the result for the data before this piece. */
export function crc32(data: Uint8Array, value = 0): number {
  let c = ~value;
  for (const b of data) c = (TABLE[(c ^ b) & 0xff] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

type Listener = (chunk: Buffer) => void;

/** The few stream calls `exporter.ts` uses. Every write is followed by a 'drain'. */
class DeflateRaw {
  readonly #stream = new CompressionStream('deflate-raw');
  readonly #writer = this.#stream.writable.getWriter();
  readonly #listeners = new Map<string, Listener[]>();

  constructor() {
    void this.#read();
  }

  on(event: string, fn: Listener): void {
    this.#listeners.set(event, [...(this.#listeners.get(event) ?? []), fn]);
  }

  once(event: string, fn: () => void): void {
    const listener = (): void => {
      this.#listeners.set(event, (this.#listeners.get(event) ?? []).filter((l) => l !== listener));
      fn();
    };
    this.on(event, listener);
  }

  write(data: Uint8Array<ArrayBuffer>): boolean {
    void this.#writer.write(data).then(() => this.#emit('drain'));
    return false;
  }

  end(): void {
    void this.#writer.close();
  }

  async #read(): Promise<void> {
    const reader = this.#stream.readable.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return this.#emit('end');
      this.#emit('data', Buffer.from(value.buffer, value.byteOffset, value.length));
    }
  }

  #emit(event: string, chunk = Buffer.alloc(0)): void {
    for (const fn of this.#listeners.get(event) ?? []) fn(chunk);
  }
}

export const createDeflateRaw = (): DeflateRaw => new DeflateRaw();
