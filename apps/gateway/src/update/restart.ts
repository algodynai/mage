type Swap = () => Promise<void>;
let restartHandler: ((swap: Swap) => void) | undefined;
let updateStop: (() => Promise<void>) | undefined;

/** The process that owns the shutdown steps sets how the gateway restarts. */
export function setGatewayRestart(handler: (swap: Swap) => void): void {
  restartHandler = handler;
}
export const getGatewayRestart = () => restartHandler;

/** A gateway that shuts down ends its build. A later start clears the record. */
export function setGatewayUpdateStop(stop: () => Promise<void>): void {
  updateStop = stop;
}
export const stopGatewayUpdate = () => updateStop?.();

type Restart = {
  /** Runs the shutdown steps, and calls `exit` when they ended or the watchdog ended them. */
  shutdown: (exit: () => void) => Promise<void>;
  swap: () => Promise<void>;
  /** The environment of the new process. */
  env: NodeJS.ProcessEnv;
  log: (message: string, error?: unknown) => void;
};

/**
 * Starts the gateway again in this process: same PID, Node, arguments and working directory.
 * A service manager or a terminal sees no change.
 */
export async function restartGateway({ shutdown, swap, env, log }: Restart): Promise<void> {
  await new Promise<void>((resolve) => { void shutdown(() => resolve()); });
  try {
    await swap();
  } catch (error) {
    log("[update] The swap failed", error);
  }
  try {
    const { execve } = process as NodeJS.Process & { execve?: (file: string, args: string[], env: NodeJS.ProcessEnv) => never };
    if (!execve) throw new Error("This Node version cannot replace its process");
    const defined = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== undefined));
    execve.call(process, process.execPath, [process.execPath, ...process.execArgv, ...process.argv.slice(1)], defined);
  } catch (error) {
    log("[update] The gateway could not start itself again", error);
    // A service manager starts it again.
    process.exit(1);
  }
}
