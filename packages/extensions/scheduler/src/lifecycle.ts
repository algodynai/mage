import { addAbortListener } from "node:events";

/** Stop observing external work without assuming it supports cancellation or ever settles. */
export async function observeUntilStopped<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return pending;
  let listener: ReturnType<typeof addAbortListener>;
  const stopped = new Promise<never>((_, reject) => {
    listener = addAbortListener(signal, () => reject(signal.reason));
  });
  try {
    return await Promise.race([stopped, pending]);
  } finally {
    listener![Symbol.dispose]();
  }
}
