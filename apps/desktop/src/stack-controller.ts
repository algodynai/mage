import type { Stack, StackStart } from "./stack.js";

export interface StackController {
  /** Current ready stack, or null while none runs. */
  current: () => Stack | null;
  /** Start a stack. A call while a start runs joins that start. Resolves to the ready stack. */
  restart: () => Promise<Stack>;
  /** Stop every running child without permanently closing the controller. */
  stop: () => Promise<void>;
  /** Cancel a pending start and stop every child. */
  shutdown: () => Promise<void>;
}

/** Keeps one start handle from the moment children can exist. */
export function createStackController(start: () => StackStart): StackController {
  let stack: Stack | null = null;
  let pending: StackStart | null = null;
  let pendingReady: Promise<Stack> | null = null;
  let closed = false;
  let generation = 0;
  let stopping: Promise<void> | null = null;

  const restart = (): Promise<Stack> => {
    if (pendingReady) return pendingReady;
    const currentGeneration = ++generation;
    const run = async (): Promise<Stack> => {
      const previous = stack;
      stack = null;
      stopping = previous ? previous.stop() : null;
      await stopping;
      if (closed || currentGeneration !== generation) throw new Error("Start cancelled");
      const handle = start();
      pending = handle;
      try {
        const started = await handle.ready;
        if (closed || currentGeneration !== generation) {
          await handle.stop();
          throw new Error("Start cancelled");
        }
        stack = started;
        return started;
      } finally {
        if (pending === handle) pending = null;
        if (pendingReady === promise) pendingReady = null;
      }
    };
    const promise = run();
    pendingReady = promise;
    return promise;
  };

  const stopAll = async () => {
    generation++;
    const previous = stack;
    stack = null;
    await Promise.all([stopping, pending?.stop(), previous?.stop()]);
  };

  return {
    current: () => stack,
    restart,
    stop: stopAll,
    shutdown: async () => {
      closed = true;
      await stopAll();
    },
  };
}
