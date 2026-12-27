type Callback<R> = (err: Error | null, result: R) => void;

/** For functions whose last argument is a callback. */
export const promisify =
  <A extends unknown[], R>(fn: (...args: [...A, Callback<R>]) => void) =>
  (...args: A): Promise<R> =>
    new Promise((resolve, reject) => fn(...args, (err, result) => (err ? reject(err) : resolve(result))));
