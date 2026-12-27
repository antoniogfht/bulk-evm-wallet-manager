interface Emitter {
  once(event: string, fn: () => void): unknown;
}

export const once = (emitter: Emitter, event: string): Promise<void> => new Promise((resolve) => void emitter.once(event, resolve));
