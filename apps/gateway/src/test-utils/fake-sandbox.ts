import path from "node:path";
import { PassThrough, type Readable, type Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { err, FileError, ok, type ExecutionEnv } from "@earendil-works/pi-durable/env";

export type FakeContainer = {
  workdir: string;
  /** The host folder of each mount target of the launch. */
  mounts: Record<string, string>;
};

/** File methods whose first argument is a path. */
const PATH_METHODS = [
  "readTextFile", "readTextLines", "readBinaryFile", "writeFile", "appendFile", "truncateFile", "flushFile", "flushDir",
  "fileInfo", "listDir", "exists", "createDir", "remove", "openTextLineReader", "openBinaryReader", "openDirReader",
] as const;

/**
 * A stand-in for Docker: each launch serves the real env protocol, and a container path reaches a host file
 * only through a mount of that launch. A shell command runs in the host folder of its working directory.
 */
export function createFakeSandbox() {
  const containers: FakeContainer[] = [];

  function launch(args: string[]) {
    const mounts = Object.fromEntries(args.filter((arg) => arg.startsWith("type=bind,")).map((arg) => {
      const [, source, target] = /^type=bind,source=(.*),target=(.*?)(?:,readonly)?$/.exec(arg)!;
      return [target!, source!];
    }));
    const workdir = args[args.indexOf("--workdir") + 1]!;
    containers.push({ workdir, mounts });

    const inside = (file: string) => path.posix.resolve(workdir, file);
    const host = (file: string) => {
      const resolved = inside(file);
      const target = Object.keys(mounts).filter((mount) => resolved === mount || resolved.startsWith(mount + "/"))
        .sort((a, b) => b.length - a.length)[0];
      return target === undefined ? undefined : mounts[target] + resolved.slice(target.length);
    };
    const missing = (file: string) => err<never, FileError>(new FileError("not_found", "No such file or directory: " + file, file));

    const env = new NodeExecutionEnv({ cwd: host(workdir) ?? "/nonexistent" });
    // One table of overrides: each method maps the path first, so the signatures do not matter here.
    type Served = Record<string, (...args: unknown[]) => unknown>;
    const real = env as unknown as Served;
    const served = Object.create(env) as Served;
    for (const method of PATH_METHODS) {
      served[method] = (file, ...rest) => {
        const mapped = host(file as string);
        return mapped === undefined ? missing(file as string) : real[method]!.call(env, mapped, ...rest);
      };
    }
    served.absolutePath = async (file) => ok(inside(file as string));
    served.canonicalPath = async (file, context) => {
      const mapped = host(file as string);
      if (mapped === undefined) return missing(file as string);
      const resolved = await real.canonicalPath!.call(env, mapped, context) as { ok: boolean };
      return resolved.ok ? ok(inside(file as string)) : resolved;
    };
    served.exec = (command, options, context) => {
      const settings = options as { cwd?: string } | undefined;
      return real.exec!.call(env, command, { ...settings, cwd: host(settings?.cwd ?? workdir) }, context);
    };

    const input = new PassThrough();
    const output = new PassThrough();
    const entry = fileURLToPath(new URL("../../../../container/agent-runner/src/env-server.ts", import.meta.url));
    const done = import(entry).then((module: { serveExecutionEnv(env: ExecutionEnv, input: Readable, output: Writable): Promise<void> }) =>
      module.serveExecutionEnv(served as unknown as ExecutionEnv, input, output)).finally(() => output.end());
    return { input, output, async close() { input.end(); await done; } };
  }

  return { containers, launch };
}
